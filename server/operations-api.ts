import express from "express";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { createStore } from "./store.ts";
import {
  createOrder,
  receiveOrder,
  stockCount,
  closeAccount,
  payObligation,
  planning,
  verifyAudit,
} from "./operations.ts";
import { askAdvisor, localAnswer, testAIConnection } from "./advisor.ts";
import {
  getAIConfigStatus,
  getProviderCredentials,
  saveAIConfig,
} from "./ai-config.ts";
import {
  applyAutopilotScan,
  applyCloudBriefing,
  initAutopilot,
  type AutopilotScheduler,
} from "./autopilot.ts";
import { forecast } from "./forecast.ts";
const amount = z.number().int().min(0).max(100000000),
  id = z.string().min(1).max(100),
  date = z.iso.date(),
  qty = z.number().int().min(1).max(100000),
  account = z.enum(["cash", "bank"]);
export function operationsRouter(
  store: Awaited<ReturnType<typeof createStore>>,
  options: { scheduler?: AutopilotScheduler; envPath?: string } = {},
) {
  const router = express.Router();
  const buildAutopilotPayload = (s: Awaited<ReturnType<typeof store.read>>) => {
    const ap = initAutopilot(s);
    const sched = options.scheduler?.status() ?? {
      running: false,
      lastCheckedAt: ap.lastRunAt,
      nextRunAt: null,
    };
    return {
      ...ap,
      scheduler: sched,
      unreadCount: ap.alerts.filter((a) => !a.acknowledged).length,
    };
  };
  router.get("/", async (_req, res) => {
    const s = await store.read();
    res.json({
      orders: s.orders,
      obligations: s.obligations,
      closings: s.closings,
      tasks: s.tasks,
      audit: [...(s.audit ?? [])].reverse().slice(0, 200),
      auditHealth: verifyAudit(s),
      planning: planning(s),
      ai: getAIConfigStatus(),
      autopilot: buildAutopilotPayload(s),
    });
  });
  router.get("/ai-config", (_req, res) => {
    res.json(getAIConfigStatus());
  });
  router.post("/ai-config", async (req, res) => {
    const b = z
      .object({
        defaultProvider: z.enum(["local", "openai", "gemini"]).optional(),
        openaiApiKey: z.string().max(300).optional(),
        openaiModel: z.string().max(100).optional(),
        clearOpenaiKey: z.boolean().optional(),
        geminiApiKey: z.string().max(300).optional(),
        geminiModel: z.string().max(100).optional(),
        clearGeminiKey: z.boolean().optional(),
      })
      .parse(req.body);
    res.json(await saveAIConfig(b, options.envPath));
  });
  router.post("/ai-config/test", async (req, res) => {
    const b = z.object({ provider: z.enum(["openai", "gemini"]) }).parse(req.body);
    const creds = getProviderCredentials(b.provider);
    if (!creds.key) {
      return res.status(400).json({
        error: `${b.provider === "openai" ? "OpenAI" : "Google Gemini"} API key is not saved yet.`,
      });
    }
    try {
      res.json(await testAIConnection(b.provider, creds));
    } catch (e: any) {
      res.status(502).json({
        error:
          e.name === "TimeoutError"
            ? `${b.provider === "openai" ? "OpenAI" : "Google Gemini"} connection timed out.`
            : e.message,
      });
    }
  });
  router.get("/autopilot", async (_req, res) => {
    const s = await store.read();
    res.json(buildAutopilotPayload(s));
  });
  router.post("/autopilot/settings", async (req, res) => {
    const b = z
      .object({
        enabled: z.boolean(),
        intervalMinutes: z.number().int().min(1).max(1440),
        autoDraftPlans: z.boolean(),
        autoExpireLoyalty: z.boolean(),
        cloudBriefing: z.boolean(),
        cloudProvider: z.enum(["openai", "gemini"]),
      })
      .parse(req.body);
    await store.transaction((s) => {
      const ap = initAutopilot(s);
      ap.settings = b;
      return ap.settings;
    }, "Background AI autopilot settings updated");
    options.scheduler?.reschedule();
    res.json(buildAutopilotPayload(await store.read()));
  });
  router.post("/autopilot/run", async (_req, res) => {
    if (options.scheduler) {
      await options.scheduler.runNow({ force: true, withBriefing: true });
    } else {
      await store.transaction(
        (s) => applyAutopilotScan(s, { force: true }),
        "Background AI scan completed",
      );
      const snapshot = await store.read();
      const ap = initAutopilot(snapshot);
      if (ap.settings.cloudBriefing) {
        const provider = ap.settings.cloudProvider;
        const creds = getProviderCredentials(provider);
        if (creds.key) {
          try {
            const reply = await askAdvisor(
              snapshot,
              "Write a concise 3-bullet executive briefing covering today's cash position, expiry/stock risks, and the single highest-priority action to review.",
              provider,
              { consent: true, key: creds.key, model: creds.model },
            );
            await store.transaction(
              (s) =>
                applyCloudBriefing(s, {
                  provider,
                  model: creds.model,
                  text: reply.answer,
                }),
              "Background AI executive briefing saved",
            );
          } catch (e: any) {
            await store.transaction((s) => {
              initAutopilot(s).lastError = e.message ?? "Cloud briefing failed";
            }, "Background AI briefing note");
          }
        }
      }
    }
    res.json(buildAutopilotPayload(await store.read()));
  });
  router.post("/autopilot/alerts/ack-all", async (_req, res) => {
    await store.transaction((s) => {
      const ap = initAutopilot(s);
      ap.alerts.forEach((a) => (a.acknowledged = true));
    }, "Background AI alerts acknowledged");
    res.json(buildAutopilotPayload(await store.read()));
  });
  router.post("/autopilot/alerts/:id/ack", async (req, res) => {
    await store.transaction((s) => {
      const ap = initAutopilot(s);
      const alert = ap.alerts.find((a) => a.id === req.params.id);
      if (!alert) throw Error("Alert not found");
      alert.acknowledged = true;
    }, "Background AI alert acknowledged");
    res.json(buildAutopilotPayload(await store.read()));
  });
  router.post("/orders", async (req, res) => {
    const b = z
      .object({
        supplierId: id,
        expected: date,
        key: z.string().uuid(),
        lines: z
          .array(z.object({ productId: id, qty, cost: amount.min(1) }))
          .min(1)
          .max(100),
      })
      .parse(req.body);
    res.json(
      await store.transaction(
        (s) => createOrder(s, b),
        "Purchase order created",
      ),
    );
  });
  router.post("/orders/:id/receive", async (req, res) => {
    const b = z
      .object({
        paid: amount,
        account,
        partial: z.boolean().optional(),
        lines: z
          .array(
            z.object({
              productId: id,
              code: id,
              expiry: date,
              qty: qty.optional(),
            }),
          )
          .min(1)
          .max(100),
      })
      .parse(req.body);
    res.json(
      await store.transaction(
        (s) => receiveOrder(s, String(req.params.id), b),
        "Purchase order received",
      ),
    );
  });
  router.post("/orders/:id/cancel", async (req, res) => {
    res.json(
      await store.transaction((s) => {
        const o = s.orders?.find((o) => o.id === req.params.id);
        if (!o || (o.status !== "ordered" && o.status !== "partial"))
          throw Error("Only an open order can be cancelled");
        o.status = "cancelled";
        return o;
      }, "Purchase order cancelled"),
    );
  });
  router.post("/stock-count", async (req, res) => {
    const b = z
      .object({
        batchId: id,
        counted: z.number().int().min(0).max(100000),
        reason: z.string().trim().min(1).max(500),
        key: z.string().uuid(),
      })
      .parse(req.body);
    res.json(
      await store.transaction(
        (s) => stockCount(s, b),
        "Inventory count correction",
      ),
    );
  });
  router.post("/closing", async (req, res) => {
    const b = z
      .object({
        account,
        counted: amount,
        note: z.string().trim().min(1).max(500),
      })
      .parse(req.body);
    res.json(
      await store.transaction(
        (s) => closeAccount(s, b),
        "Account reconciliation recorded",
      ),
    );
  });
  router.post("/obligations", async (req, res) => {
    const b = z
      .object({
        title: z.string().trim().min(1).max(120),
        dueDate: date,
        amount: amount.min(1),
        recurrence: z
          .enum(["none", "weekly", "monthly", "quarterly"])
          .default("none"),
      })
      .parse(req.body);
    res.json(
      await store.transaction((s) => {
        const value = { ...b, id: randomUUID(), status: "planned" as const };
        s.obligations!.push(value);
        return value;
      }, "Planned expense created"),
    );
  });
  router.post("/obligations/:id/pay", async (req, res) => {
    const b = z.object({ account }).parse(req.body);
    res.json(
      await store.transaction(
        (s) => payObligation(s, String(req.params.id), b),
        "Planned expense paid",
      ),
    );
  });
  router.post("/obligations/:id/cancel", async (req, res) =>
    res.json(
      await store.transaction((s) => {
        const o = s.obligations?.find((o) => o.id === req.params.id);
        if (!o || o.status !== "planned")
          throw Error("Only planned expenses can be cancelled");
        o.status = "cancelled";
        return o;
      }, "Planned expense cancelled"),
    ),
  );
  router.post("/tasks", async (req, res) => {
    const b = z
      .object({ title: z.string().trim().min(1).max(180), dueDate: date })
      .parse(req.body);
    res.json(
      await store.transaction((s) => {
        const task = { ...b, id: randomUUID(), done: false };
        s.tasks!.push(task);
        return task;
      }, "Business task created"),
    );
  });
  router.post("/tasks/:id", async (req, res) => {
    const b = z.object({ done: z.boolean() }).parse(req.body);
    res.json(
      await store.transaction((s) => {
        const task = s.tasks?.find((t) => t.id === req.params.id);
        if (!task) throw Error("Task not found");
        task.done = b.done;
        return task;
      }, "Business task updated"),
    );
  });
  const requests = new Map<string, { count: number; until: number }>();
  router.post("/advisor", async (req, res) => {
    const b = z
      .object({
        question: z.string().trim().min(3).max(1500),
        provider: z.enum(["local", "openai", "gemini"]),
        consent: z.boolean().default(false),
      })
      .parse(req.body);
    const s = await store.read();
    if (b.provider === "local") return res.json(localAnswer(s, b.question));
    const label = b.provider === "openai" ? "OpenAI" : "Google Gemini";
    if (!b.consent)
      return res.status(400).json({
        error: `Confirm sharing your question and aggregate business figures with ${label}`,
      });
    const creds = getProviderCredentials(b.provider);
    if (!creds.key || !creds.model)
      return res.status(503).json({
        error: `${label} is not configured. Add your API key in Connected AI advisor → API keys.`,
      });
    const ip = req.ip ?? "local",
      used = requests.get(ip);
    if (used && used.until > Date.now() && used.count >= 6)
      return res
        .status(429)
        .json({ error: "AI request limit reached; try again in one minute." });
    requests.set(ip, {
      count: used && used.until > Date.now() ? used.count + 1 : 1,
      until: Date.now() + 60000,
    });
    try {
      res.json(
        await askAdvisor(s, b.question, b.provider, {
          consent: b.consent,
          key: creds.key,
          model: creds.model,
        }),
      );
    } catch (e: any) {
      res.status(502).json({
        error:
          e.name === "TimeoutError"
            ? `${label} timed out; local advice is still available.`
            : e.message,
      });
    }
  });
  router.post("/simulate", async (req, res) => {
    const b = z
      .object({
        productId: id,
        price: amount.min(1),
        cost: amount.min(1),
        orderQty: z.number().int().min(0).max(10000),
        demandChange: z.number().min(-80).max(100),
      })
      .parse(req.body);
    const s = await store.read(),
      p = s.products.find((p) => p.id === b.productId);
    if (!p) throw Error("Product not found");
    const f = forecast(s, p.id),
      stock = s.batches
        .filter(
          (x) =>
            x.productId === p.id &&
            x.expiry >= new Date().toISOString().slice(0, 10),
        )
        .reduce((a, x) => a + x.qty, 0),
      demand = Math.max(0, Math.round(f.next7 * (1 + b.demandChange / 100))),
      sold = Math.min(demand, stock + b.orderQty),
      revenue = sold * b.price,
      estimatedCogs = sold * b.cost;
    res.json({
      demand,
      sold,
      revenue,
      estimatedCogs,
      contribution: revenue - estimatedCogs,
      purchaseSpend: b.orderQty * b.cost,
      unfilled: Math.max(0, demand - sold),
      remaining: stock + b.orderQty - sold,
      warning:
        "Illustrative 7-day scenario. Demand change is your assumption, not learned price elasticity. Uses one assumed unit cost; excludes tax, fees, batch expiry, existing batch-cost differences and operating expenses.",
    });
  });
  return router;
}
