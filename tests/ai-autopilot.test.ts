import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed, shift } from "../server/domain.ts";
import { upgrade } from "../server/professional.ts";
import { verifyAudit } from "../server/operations.ts";
import { geminiAnswer, testAIConnection } from "../server/advisor.ts";
import {
  getAIConfigStatus,
  maskKey,
  saveAIConfig,
} from "../server/ai-config.ts";
import {
  analyzeShopState,
  applyAutopilotScan,
  initAutopilot,
} from "../server/autopilot.ts";
import { createStore } from "../server/store.ts";
import { createApp } from "../server/app.ts";

function cleanEnv<T>(fn: () => Promise<T>) {
  const keys = [
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "SMARTBIZ_AI_DEFAULT_PROVIDER",
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  keys.forEach((k) => delete process.env[k]);
  return fn().finally(() => {
    keys.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });
}

test("AI key config writes safely to .env, masks keys, preserves unrelated entries, and blocks injection", async () => {
  await cleanEnv(async () => {
    const dir = await mkdtemp(join(tmpdir(), "smartbiz-env-"));
    const envPath = join(dir, ".env");
    try {
      await writeFile(envPath, "PORT=3001\n# Existing comment\n");
      const saved = await saveAIConfig(
        {
          geminiApiKey: "AIzaSyTestKeyValue1234567890",
          geminiModel: "gemini-2.5-flash",
          openaiApiKey: "sk-proj-testkeyvalue987654321",
          openaiModel: "gpt-4.1-mini",
          defaultProvider: "gemini",
        },
        envPath,
      );
      assert.equal(saved.configured, true);
      assert.equal(saved.defaultProvider, "gemini");
      assert.equal(saved.gemini.configured, true);
      assert.equal(saved.gemini.maskedKey, maskKey("AIzaSyTestKeyValue1234567890"));
      assert.ok(!JSON.stringify(saved).includes("AIzaSyTestKeyValue1234567890"));
      assert.ok(!JSON.stringify(saved).includes("sk-proj-testkeyvalue987654321"));

      const raw = await readFile(envPath, "utf8");
      assert.match(raw, /PORT=3001/);
      assert.match(raw, /# Existing comment/);
      assert.match(raw, /GEMINI_API_KEY=AIzaSyTestKeyValue1234567890/);
      assert.match(raw, /OPENAI_API_KEY=sk-proj-testkeyvalue987654321/);

      await assert.rejects(
        () => saveAIConfig({ openaiApiKey: "sk-bad\nINJECT=1" }, envPath),
        /single line/,
      );

      const cleared = await saveAIConfig(
        { clearGeminiKey: true, clearOpenaiKey: true },
        envPath,
      );
      assert.equal(cleared.configured, false);
      assert.equal(getAIConfigStatus().gemini.configured, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

test("Gemini advisor requires consent, uses x-goog-api-key header, and parses response text", async () => {
  const s = upgrade(seed());
  let called = false;
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  const fetcher: typeof fetch = async (url, init) => {
    called = true;
    capturedUrl = String(url);
    capturedHeaders = (init?.headers as Record<string, string>) ?? {};
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: "Cash position is healthy based on version 0." }],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  await assert.rejects(
    () =>
      geminiAnswer(s, "How is my cash?", {
        consent: false,
        key: "AIzaSyExampleKey123456789",
        model: "gemini-2.5-flash",
        fetcher,
      }),
    /Confirm sharing/,
  );
  assert.equal(called, false);

  const reply = await geminiAnswer(s, "How is my cash?", {
    consent: true,
    key: "AIzaSyExampleKey123456789",
    model: "gemini-2.5-flash",
    fetcher,
  });
  assert.equal(reply.provider, "gemini");
  assert.match(reply.answer, /Cash position is healthy/);
  assert.ok(!capturedUrl.includes("AIzaSyExampleKey123456789"));
  assert.equal(capturedHeaders["x-goog-api-key"], "AIzaSyExampleKey123456789");

  const ping = await testAIConnection("gemini", {
    key: "AIzaSyExampleKey123456789",
    model: "gemini-2.5-flash",
    fetcher,
  });
  assert.equal(ping.ok, true);
  assert.equal(ping.provider, "gemini");
});

test("Background AI autopilot detects risks, avoids duplicate churn, and preserves audit integrity", async () => {
  const store = await createStore({ test: true });
  try {
    await store.transaction((s) => {
      s.batches.push({
        id: "expired-test",
        productId: "p1",
        code: "EXP-1",
        qty: 5,
        cost: 4000,
        expiry: shift(-2),
      });
      s.obligations!.push({
        id: "ob-1",
        title: "Rent",
        dueDate: shift(3),
        amount: 50000000,
        status: "planned",
      });
    }, "Seed risk scenario");

    const snap = await store.read();
    const candidates = analyzeShopState(snap);
    assert.ok(candidates.some((c) => c.category === "expiry" && c.severity === "critical"));
    assert.ok(candidates.some((c) => c.category === "cash" && c.severity === "critical"));

    const first = await store.transaction(
      (s) => applyAutopilotScan(s),
      "Background AI scan completed",
    );
    assert.equal(first.changed, true);

    const second = await store.transaction(
      (s) => applyAutopilotScan(s),
      "Background AI scan completed",
    );
    assert.equal(second.changed, false);

    const after = await store.read();
    assert.equal(verifyAudit(after).valid, true);
    assert.ok(initAutopilot(after).alerts.length >= 2);
  } finally {
    await store.close();
  }
});

test("Autopilot and AI config API endpoints enforce validation, masking, and acknowledgment", async () => {
  await cleanEnv(async () => {
    const dir = await mkdtemp(join(tmpdir(), "smartbiz-api-env-"));
    const envPath = join(dir, ".env");
    const store = await createStore({ test: true });
    const app = createApp(store, { auth: false, envPath });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    try {
      const saveRes = await fetch(url + "/api/operations/ai-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          geminiApiKey: "AIzaSyApiRouteTest12345678",
          geminiModel: "gemini-2.5-flash",
          defaultProvider: "gemini",
        }),
      });
      assert.equal(saveRes.status, 200);
      const saved = await saveRes.json();
      assert.equal(saved.gemini.configured, true);
      assert.ok(!JSON.stringify(saved).includes("AIzaSyApiRouteTest12345678"));

      const runRes = await fetch(url + "/api/operations/autopilot/run", {
        method: "POST",
      });
      assert.equal(runRes.status, 200);
      const ap = await runRes.json();
      assert.ok(ap.lastRunAt);
      assert.equal(ap.lastStatus, "ok");

      if (ap.alerts.length > 0) {
        const ackRes = await fetch(
          url + `/api/operations/autopilot/alerts/${ap.alerts[0].id}/ack`,
          { method: "POST" },
        );
        assert.equal(ackRes.status, 200);
        const acked = await ackRes.json();
        assert.equal(acked.alerts[0].acknowledged, true);
      }

      const consentRes = await fetch(url + "/api/operations/advisor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "Summarize cash",
          provider: "gemini",
          consent: false,
        }),
      });
      assert.equal(consentRes.status, 400);
    } finally {
      server.close();
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
