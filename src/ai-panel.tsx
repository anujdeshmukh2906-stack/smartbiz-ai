import React, { useEffect, useRef, useState } from "react";
import {
  Bell,
  Check,
  CheckCheck,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";

async function aiRequest(path: string, body?: unknown) {
  const r = await fetch(
    "/api/operations" + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const v = await r.json();
  if (!r.ok) throw Error(v.error ?? "Request failed");
  return v;
}

const fmtTime = (iso?: string | null) => {
  if (!iso) return "Not yet";
  try {
    return new Date(iso).toLocaleString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    });
  } catch {
    return iso;
  }
};

export function AutopilotBell({
  autopilot,
  onNavigate,
  onRefresh,
}: {
  autopilot: any;
  onNavigate: (page: string) => void;
  onRefresh: (next: any) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const unread = autopilot?.unreadCount ?? 0;
  const alerts: any[] = autopilot?.alerts ?? [];
  const enabled = Boolean(autopilot?.settings?.enabled);

  const scanNow = async () => {
    setScanning(true);
    try {
      const next = await aiRequest("/autopilot/run", {});
      onRefresh(next);
    } finally {
      setScanning(false);
    }
  };

  const ack = async (id: string) => {
    const next = await aiRequest(`/autopilot/alerts/${id}/ack`, {});
    onRefresh(next);
  };

  const ackAll = async () => {
    const next = await aiRequest("/autopilot/alerts/ack-all", {});
    onRefresh(next);
  };

  return (
    <div className="ai-bell-wrap" ref={wrapRef}>
      <button
        type="button"
        className="ai-bell-btn"
        aria-label={`Background AI alerts (${unread} unread)`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Bell size={18} />
        {enabled && unread === 0 && <span className="ai-live-dot" />}
        {unread > 0 && (
          <span className="ai-bell-badge">{unread > 9 ? "9+" : unread}</span>
        )}
      </button>
      {open && (
        <div className="ai-popover" role="region" aria-label="Background AI feed">
          <div className="ai-popover-head">
            <div>
              <strong>
                <Sparkles size={15} /> Background AI
              </strong>
              <small>
                {enabled
                  ? `Active · every ${autopilot?.settings?.intervalMinutes ?? 15}m`
                  : "Paused"}{" "}
                · Last scan {fmtTime(autopilot?.lastRunAt)}
              </small>
            </div>
          </div>
          <div className="ai-popover-actions">
            <button type="button" onClick={scanNow} disabled={scanning}>
              <RefreshCw size={12} className={scanning ? "spin" : ""} />{" "}
              {scanning ? "Scanning…" : "Scan now"}
            </button>
            {unread > 0 && (
              <button type="button" onClick={ackAll}>
                <CheckCheck size={12} /> Mark all read
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onNavigate("Connected AI advisor");
              }}
            >
              AI settings
            </button>
          </div>
          {!alerts.length ? (
            <p className="muted" style={{ fontSize: 12 }}>
              Everything looks clear right now. Background AI is watching your
              stock, expiry, cash commitments, dues and anomalies.
            </p>
          ) : (
            <div className="ai-alert-list">
              {alerts.slice(0, 8).map((a) => (
                <div
                  key={a.id}
                  className={`ai-alert-card ${a.severity} ${a.acknowledged ? "acked" : ""}`}
                >
                  <div className="ai-alert-top">
                    <strong>{a.title}</strong>
                    <span className="pill">{a.category}</span>
                  </div>
                  <p>{a.message}</p>
                  <div className="ai-alert-foot">
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onNavigate(a.page);
                      }}
                    >
                      {a.actionLabel}
                    </button>
                    {!a.acknowledged && (
                      <button type="button" onClick={() => ack(a.id)}>
                        <Check size={12} /> Dismiss
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AutopilotStrip({
  autopilot,
  onNavigate,
  onRefresh,
}: {
  autopilot: any;
  onNavigate: (page: string) => void;
  onRefresh: (next: any) => void;
}) {
  const [scanning, setScanning] = useState(false);
  if (!autopilot) return null;
  const enabled = Boolean(autopilot.settings?.enabled);
  const unread = autopilot.unreadCount ?? 0;

  return (
    <section className="autopilot-strip" aria-label="Background AI status">
      <div className="autopilot-strip-main">
        <div className="autopilot-strip-icon">
          <Sparkles size={18} />
        </div>
        <div>
          <strong>
            Background AI {enabled ? "watching your shop" : "paused"}
            {unread > 0 ? ` · ${unread} unread insight${unread === 1 ? "" : "s"}` : ""}
          </strong>
          <small>
            {autopilot.lastSummary ?? "Ready to scan stock, expiry, cash flow and anomalies."} ·
            Last scan: {fmtTime(autopilot.lastRunAt)}
          </small>
        </div>
      </div>
      <div className="autopilot-strip-actions">
        <button
          type="button"
          disabled={scanning}
          onClick={async () => {
            setScanning(true);
            try {
              onRefresh(await aiRequest("/autopilot/run", {}));
            } finally {
              setScanning(false);
            }
          }}
        >
          <RefreshCw size={14} className={scanning ? "spin" : ""} />{" "}
          {scanning ? "Scanning…" : "Run scan"}
        </button>
        <button
          type="button"
          onClick={() => onNavigate("Connected AI advisor")}
        >
          <KeyRound size={14} /> AI &amp; keys
        </button>
      </div>
    </section>
  );
}

export function AIKeySettings({
  status,
  onChange,
}: {
  status: any;
  onChange: (next: any) => void;
}) {
  const [openaiKey, setOpenaiKey] = useState("");
  const [openaiModel, setOpenaiModel] = useState(
    status?.openai?.model ?? "gpt-4.1-mini",
  );
  const [showOpenai, setShowOpenai] = useState(false);

  const [geminiKey, setGeminiKey] = useState("");
  const [geminiModel, setGeminiModel] = useState(
    status?.gemini?.model ?? "gemini-2.5-flash",
  );
  const [showGemini, setShowGemini] = useState(false);

  const [defaultProvider, setDefaultProvider] = useState(
    status?.defaultProvider ?? "local",
  );
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    setOpenaiModel(status?.openai?.model ?? "gpt-4.1-mini");
    setGeminiModel(status?.gemini?.model ?? "gemini-2.5-flash");
    setDefaultProvider(status?.defaultProvider ?? "local");
  }, [
    status?.openai?.model,
    status?.gemini?.model,
    status?.defaultProvider,
  ]);

  const save = async (payload: any, label: string) => {
    setBusy(label);
    setError("");
    setMessage("");
    try {
      const next = await aiRequest("/ai-config", payload);
      onChange(next);
      setOpenaiKey("");
      setGeminiKey("");
      setMessage(`${label} saved securely to server .env.`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const test = async (provider: "openai" | "gemini") => {
    setBusy(`test-${provider}`);
    setError("");
    setMessage("");
    try {
      const res = await aiRequest("/ai-config/test", { provider });
      setMessage(
        `${provider === "openai" ? "OpenAI" : "Google Gemini"} connected (${res.model}, ${res.latencyMs} ms).`,
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-title">
        <div>
          <span className="eyebrow">SECURE SERVER-SIDE KEYS</span>
          <h2>Attach your AI API key</h2>
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Keys are written directly to the server <code>.env</code> file
            (ignored by Git) and never returned to the browser.
          </p>
        </div>
        <KeyRound size={22} />
      </div>

      <div style={{ maxWidth: 320, marginTop: 14 }}>
        <label>
          Default advisor provider
          <select
            value={defaultProvider}
            onChange={(e) => {
              const next = e.target.value;
              setDefaultProvider(next);
              save({ defaultProvider: next }, "Default provider");
            }}
          >
            <option value="local">Local statistical engine (no key needed)</option>
            <option value="gemini" disabled={!status?.gemini?.configured}>
              Google Gemini{" "}
              {status?.gemini?.configured
                ? `(${status.gemini.model})`
                : "(save key below)"}
            </option>
            <option value="openai" disabled={!status?.openai?.configured}>
              OpenAI{" "}
              {status?.openai?.configured
                ? `(${status.openai.model})`
                : "(save key below)"}
            </option>
          </select>
        </label>
      </div>

      <div className="ai-cards-grid">
        <div className="ai-provider-card">
          <div className="ai-provider-head">
            <strong>
              <Sparkles size={16} /> Google Gemini
            </strong>
            <span
              className={`ai-status-badge ${status?.gemini?.configured ? "connected" : ""}`}
            >
              {status?.gemini?.configured
                ? `Connected · ${status.gemini.maskedKey}`
                : "Not set"}
            </span>
          </div>
          <label>
            Gemini API key
            <div className="ai-key-row">
              <input
                type={showGemini ? "text" : "password"}
                autoComplete="off"
                placeholder={
                  status?.gemini?.configured
                    ? "Enter a new key to replace saved key"
                    : "AIza..."
                }
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
              />
              <button
                type="button"
                aria-label={showGemini ? "Hide Gemini key" : "Show Gemini key"}
                onClick={() => setShowGemini((v) => !v)}
              >
                {showGemini ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </label>
          <label>
            Model ID
            <input
              value={geminiModel}
              onChange={(e) => setGeminiModel(e.target.value)}
              placeholder="gemini-2.5-flash"
            />
          </label>
          <div className="row-actions">
            <button
              type="button"
              className="primary"
              disabled={busy !== ""}
              onClick={() =>
                save(
                  { geminiApiKey: geminiKey || undefined, geminiModel },
                  "Google Gemini",
                )
              }
            >
              {busy === "Google Gemini" ? "Saving…" : "Save Gemini"}
            </button>
            {status?.gemini?.configured && (
              <>
                <button
                  type="button"
                  disabled={busy !== ""}
                  onClick={() => test("gemini")}
                >
                  {busy === "test-gemini" ? "Testing…" : "Test connection"}
                </button>
                <button
                  type="button"
                  disabled={busy !== ""}
                  onClick={() =>
                    save({ clearGeminiKey: true }, "Removed Gemini key")
                  }
                >
                  <Trash2 size={14} /> Remove
                </button>
              </>
            )}
          </div>
        </div>

        <div className="ai-provider-card">
          <div className="ai-provider-head">
            <strong>
              <Zap size={16} /> OpenAI
            </strong>
            <span
              className={`ai-status-badge ${status?.openai?.configured ? "connected" : ""}`}
            >
              {status?.openai?.configured
                ? `Connected · ${status.openai.maskedKey}`
                : "Not set"}
            </span>
          </div>
          <label>
            OpenAI API key
            <div className="ai-key-row">
              <input
                type={showOpenai ? "text" : "password"}
                autoComplete="off"
                placeholder={
                  status?.openai?.configured
                    ? "Enter a new key to replace saved key"
                    : "sk-..."
                }
                value={openaiKey}
                onChange={(e) => setOpenaiKey(e.target.value)}
              />
              <button
                type="button"
                aria-label={showOpenai ? "Hide OpenAI key" : "Show OpenAI key"}
                onClick={() => setShowOpenai((v) => !v)}
              >
                {showOpenai ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </label>
          <label>
            Model ID
            <input
              value={openaiModel}
              onChange={(e) => setOpenaiModel(e.target.value)}
              placeholder="gpt-4.1-mini"
            />
          </label>
          <div className="row-actions">
            <button
              type="button"
              className="primary"
              disabled={busy !== ""}
              onClick={() =>
                save(
                  { openaiApiKey: openaiKey || undefined, openaiModel },
                  "OpenAI",
                )
              }
            >
              {busy === "OpenAI" ? "Saving…" : "Save OpenAI"}
            </button>
            {status?.openai?.configured && (
              <>
                <button
                  type="button"
                  disabled={busy !== ""}
                  onClick={() => test("openai")}
                >
                  {busy === "test-openai" ? "Testing…" : "Test connection"}
                </button>
                <button
                  type="button"
                  disabled={busy !== ""}
                  onClick={() =>
                    save({ clearOpenaiKey: true }, "Removed OpenAI key")
                  }
                >
                  <Trash2 size={14} /> Remove
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {message && (
        <p role="status" className="alert success" style={{ marginTop: 14 }}>
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="alert error" style={{ marginTop: 14 }}>
          {error}
        </p>
      )}
    </section>
  );
}

export function AutopilotControlPanel({
  autopilot,
  aiStatus,
  onChange,
  onNavigate,
}: {
  autopilot: any;
  aiStatus: any;
  onChange: (next: any) => void;
  onNavigate?: (page: string) => void;
}) {
  const [settings, setSettings] = useState(autopilot?.settings);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    setSettings(autopilot?.settings);
  }, [JSON.stringify(autopilot?.settings)]);

  if (!settings) return null;

  const saveSettings = async (nextSettings: any) => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const next = await aiRequest("/autopilot/settings", nextSettings);
      onChange(next);
      setMsg("Background AI settings updated.");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const next = await aiRequest("/autopilot/run", {});
      onChange(next);
      setMsg(next.lastSummary ?? "Background scan completed.");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const alerts: any[] = autopilot?.alerts ?? [];
  const runs: any[] = autopilot?.runs ?? [];

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-title">
        <div>
          <span className="eyebrow">BACKGROUND INTELLIGENCE</span>
          <h2>Background AI Autopilot</h2>
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Continuously monitors stockouts, expiry exposure, cash commitments,
            overdue orders, heavy discounts and loyalty points — without blocking
            your billing screen.
          </p>
        </div>
        <button type="button" className="primary" disabled={busy} onClick={runNow}>
          <RefreshCw size={15} className={busy ? "spin" : ""} />{" "}
          {busy ? "Running…" : "Run scan now"}
        </button>
      </div>

      <div className="form-grid" style={{ marginTop: 16 }}>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={Boolean(settings.enabled)}
            onChange={(e) =>
              saveSettings({ ...settings, enabled: e.target.checked })
            }
          />
          <span>
            Enable background scanning
            <small>Runs automatically while the server is running.</small>
          </span>
        </label>
        <label>
          Scan interval (minutes)
          <select
            value={settings.intervalMinutes}
            onChange={(e) =>
              saveSettings({
                ...settings,
                intervalMinutes: Number(e.target.value),
              })
            }
          >
            <option value={1}>Every 1 minute</option>
            <option value={5}>Every 5 minutes</option>
            <option value={15}>Every 15 minutes</option>
            <option value={30}>Every 30 minutes</option>
            <option value={60}>Every 1 hour</option>
            <option value={360}>Every 6 hours</option>
            <option value={1440}>Daily (24 hours)</option>
          </select>
        </label>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={Boolean(settings.autoDraftPlans)}
            onChange={(e) =>
              saveSettings({ ...settings, autoDraftPlans: e.target.checked })
            }
          />
          <span>
            Auto-draft ProfitShield plans
            <small>Creates pending review drafts only — never spends money.</small>
          </span>
        </label>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={Boolean(settings.autoExpireLoyalty)}
            onChange={(e) =>
              saveSettings({ ...settings, autoExpireLoyalty: e.target.checked })
            }
          />
          <span>
            Auto-expire lapsed loyalty points
            <small>Processes expired points automatically during scans.</small>
          </span>
        </label>
        <label className="switch-label">
          <input
            type="checkbox"
            checked={Boolean(settings.cloudBriefing)}
            disabled={!aiStatus?.configured}
            onChange={(e) =>
              saveSettings({ ...settings, cloudBriefing: e.target.checked })
            }
          />
          <span>
            Generate cloud AI executive briefing
            <small>
              Opt-in: sends aggregate summary (no names/phones/notes) to your
              attached API key during background scans.
            </small>
          </span>
        </label>
        <label>
          Briefing provider
          <select
            value={settings.cloudProvider}
            onChange={(e) =>
              saveSettings({ ...settings, cloudProvider: e.target.value })
            }
          >
            <option value="gemini" disabled={!aiStatus?.gemini?.configured}>
              Google Gemini
            </option>
            <option value="openai" disabled={!aiStatus?.openai?.configured}>
              OpenAI
            </option>
          </select>
        </label>
      </div>

      {autopilot?.lastBriefing && (
        <div className="ai-briefing-card">
          <span className="eyebrow">
            LATEST EXECUTIVE BRIEFING ·{" "}
            {autopilot.lastBriefing.provider.toUpperCase()} ·{" "}
            {fmtTime(autopilot.lastBriefing.at)}
          </span>
          <p>{autopilot.lastBriefing.text}</p>
        </div>
      )}

      {autopilot?.lastError && (
        <p role="alert" className="alert error" style={{ marginTop: 12 }}>
          Last briefing note: {autopilot.lastError}
        </p>
      )}
      {msg && (
        <p role="status" className="alert success" style={{ marginTop: 12 }}>
          {msg}
        </p>
      )}
      {err && (
        <p role="alert" className="alert error" style={{ marginTop: 12 }}>
          {err}
        </p>
      )}

      <div style={{ marginTop: 16 }}>
        <strong style={{ display: "block", marginBottom: 10 }}>
          Active insights ({alerts.length})
        </strong>
        {!alerts.length ? (
          <p className="muted" style={{ fontSize: 12 }}>
            No active alerts. Click “Run scan now” to analyze the latest records.
          </p>
        ) : (
          <div className="ai-alert-list">
            {alerts.map((a) => (
              <div
                key={a.id}
                className={`ai-alert-card ${a.severity} ${a.acknowledged ? "acked" : ""}`}
              >
                <div className="ai-alert-top">
                  <strong>{a.title}</strong>
                  <span className="pill">{a.severity}</span>
                </div>
                <p>{a.message}</p>
                <div className="ai-alert-foot">
                  {onNavigate && (
                    <button type="button" onClick={() => onNavigate(a.page)}>
                      {a.actionLabel}
                    </button>
                  )}
                  {!a.acknowledged && (
                    <button
                      type="button"
                      onClick={async () =>
                        onChange(
                          await aiRequest(`/autopilot/alerts/${a.id}/ack`, {}),
                        )
                      }
                    >
                      <Check size={12} /> Dismiss
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {runs.length > 0 && (
        <details className="evidence" style={{ marginTop: 16 }}>
          <summary>Recent background scan history ({runs.length})</summary>
          <div className="table-wrap" style={{ marginTop: 10 }}>
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Summary</th>
                  <th>Insights</th>
                  <th>Duration</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 10).map((r) => (
                  <tr key={r.id}>
                    <td>{fmtTime(r.at)}</td>
                    <td>{r.summary}</td>
                    <td>{r.alertsFound}</td>
                    <td>{r.durationMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
