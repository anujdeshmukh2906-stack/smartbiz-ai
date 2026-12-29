import { randomUUID } from "node:crypto";
import { day, shift, metrics, recommend, type State } from "./domain.ts";
import { forecast } from "./forecast.ts";
import { planning } from "./operations.ts";
import { expireLoyalty } from "./loyalty.ts";
import { askAdvisor } from "./advisor.ts";
import { getProviderCredentials, type CloudProvider } from "./ai-config.ts";
import type { createStore } from "./store.ts";

export type AutopilotSeverity = "critical" | "warning" | "info" | "success";
export type AutopilotCategory =
  | "expiry"
  | "stock"
  | "cash"
  | "profit"
  | "dues"
  | "loyalty"
  | "orders"
  | "ai-briefing";

export type AutopilotAlert = {
  id: string;
  fingerprint: string;
  category: AutopilotCategory;
  severity: AutopilotSeverity;
  title: string;
  message: string;
  page: string;
  actionLabel: string;
  createdAt: string;
  updatedAt: string;
  acknowledged: boolean;
  source: "background-engine" | "openai" | "gemini";
};

export type AutopilotSettings = {
  enabled: boolean;
  intervalMinutes: number;
  autoDraftPlans: boolean;
  autoExpireLoyalty: boolean;
  cloudBriefing: boolean;
  cloudProvider: CloudProvider;
};

export type AutopilotRun = {
  id: string;
  at: string;
  durationMs: number;
  alertsFound: number;
  draftedPlanId?: string;
  loyaltyExpired?: number;
  briefingProvider?: string;
  summary: string;
  status: "ok" | "error";
};

export type AutopilotState = {
  settings: AutopilotSettings;
  lastRunAt: string | null;
  lastStatus: "idle" | "running" | "ok" | "error";
  lastError: string | null;
  lastSummary: string | null;
  lastBriefing: {
    at: string;
    provider: string;
    model?: string;
    text: string;
  } | null;
  runs: AutopilotRun[];
  alerts: AutopilotAlert[];
};

export const defaultAutopilotSettings: AutopilotSettings = {
  enabled: true,
  intervalMinutes: 15,
  autoDraftPlans: true,
  autoExpireLoyalty: true,
  cloudBriefing: false,
  cloudProvider: "gemini",
};

const fmt = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format((n ?? 0) / 100);

export function initAutopilot(s: State): AutopilotState {
  if (!s.autopilot) {
    s.autopilot = {
      settings: { ...defaultAutopilotSettings },
      lastRunAt: null,
      lastStatus: "idle",
      lastError: null,
      lastSummary: null,
      lastBriefing: null,
      runs: [],
      alerts: [],
    };
  } else {
    s.autopilot.settings = {
      ...defaultAutopilotSettings,
      ...s.autopilot.settings,
    };
    s.autopilot.runs ??= [];
    s.autopilot.alerts ??= [];
  }
  return s.autopilot;
}

type CandidateAlert = Omit<
  AutopilotAlert,
  "id" | "createdAt" | "updatedAt" | "acknowledged"
>;

export function analyzeShopState(s: State, asOf = day()): CandidateAlert[] {
  const alerts: CandidateAlert[] = [];
  const nearExpiryLimit = shift(7, asOf);
  const m = metrics(s);
  const plan = planning(structuredClone(s));

  // 1. Expired stock needing write-off
  const expiredBatches = s.batches.filter((b) => b.qty > 0 && b.expiry < asOf);
  if (expiredBatches.length) {
    const cost = expiredBatches.reduce((a, b) => a + b.qty * b.cost, 0);
    const units = expiredBatches.reduce((a, b) => a + b.qty, 0);
    alerts.push({
      fingerprint: `expired:${expiredBatches.length}:${units}:${cost}`,
      category: "expiry",
      severity: "critical",
      title: `${units} expired units still in stock`,
      message: `${expiredBatches.length} expired batch${expiredBatches.length === 1 ? "" : "es"} tie up ${fmt(cost)} of recorded cost. Expired stock is blocked at POS until written off.`,
      page: "Expiry manager",
      actionLabel: "Open Expiry manager",
      source: "background-engine",
    });
  }

  // 2. Near-expiry stock within 7 days
  const expiringSoon = s.batches.filter(
    (b) => b.qty > 0 && b.expiry >= asOf && b.expiry <= nearExpiryLimit,
  );
  if (expiringSoon.length) {
    const cost = expiringSoon.reduce((a, b) => a + b.qty * b.cost, 0);
    const units = expiringSoon.reduce((a, b) => a + b.qty, 0);
    alerts.push({
      fingerprint: `expiring:${expiringSoon.length}:${units}:${nearExpiryLimit}`,
      category: "expiry",
      severity: "warning",
      title: `${units} units expire within 7 days`,
      message: `${expiringSoon.length} batch${expiringSoon.length === 1 ? "" : "es"} (${fmt(cost)} cost) expire on or before ${nearExpiryLimit}. Consider prioritizing sales or reviewing offers.`,
      page: "Expiry manager",
      actionLabel: "Review batches",
      source: "background-engine",
    });
  }

  // 3. Low stock & projected stockout risks
  const lowProducts = s.products.filter((p) => {
    const qty = s.batches
      .filter((b) => b.productId === p.id && b.expiry >= asOf)
      .reduce((a, b) => a + b.qty, 0);
    return qty < p.reorder;
  });
  const stockoutRisk = s.products
    .map((p) => {
      const qty = s.batches
        .filter((b) => b.productId === p.id && b.expiry >= asOf)
        .reduce((a, b) => a + b.qty, 0);
      const fc = forecast(s, p.id, asOf);
      return { p, qty, next7: fc.next7 };
    })
    .filter((x) => x.next7 > 0 && x.qty < x.next7);

  if (lowProducts.length || stockoutRisk.length) {
    const criticalCount = stockoutRisk.filter((x) => x.qty === 0).length;
    const names = Array.from(
      new Set([
        ...stockoutRisk.map((x) => x.p.name),
        ...lowProducts.map((p) => p.name),
      ]),
    ).slice(0, 3);
    alerts.push({
      fingerprint: `stock:${lowProducts.map((p) => p.id).sort().join(",")}|${stockoutRisk.map((x) => x.p.id).sort().join(",")}`,
      category: "stock",
      severity: criticalCount > 0 ? "critical" : "warning",
      title:
        lowProducts.length > 0
          ? `${lowProducts.length} item${lowProducts.length === 1 ? "" : "s"} below reorder level`
          : `${stockoutRisk.length} item${stockoutRisk.length === 1 ? "" : "s"} risk 7-day stockout`,
      message: `${names.join(", ")}${lowProducts.length + stockoutRisk.length > 3 ? " and others" : ""} need replenishment attention based on reorder rules and 7-day demand forecast.`,
      page: "ProfitShield AI",
      actionLabel: "Plan restock",
      source: "background-engine",
    });
  }

  // 4. Cash-flow / uncommitted funds check
  if (plan.freeCash < 0) {
    alerts.push({
      fingerprint: `cash-neg:${Math.round(plan.freeCash / 10000)}`,
      category: "cash",
      severity: "critical",
      title: `Commitments exceed funds by ${fmt(Math.abs(plan.freeCash))}`,
      message: `Current funds (${fmt(plan.cash)}) do not fully cover supplier dues, GST, open orders, approved plans and planned expenses.`,
      page: "Cash-flow planner",
      actionLabel: "Open Cash-flow planner",
      source: "background-engine",
    });
  } else if (plan.calendar?.some((d) => d.balance < 0)) {
    const firstNeg = plan.calendar.find((d) => d.balance < 0)!;
    alerts.push({
      fingerprint: `cash-cal:${firstNeg.date}`,
      category: "cash",
      severity: "warning",
      title: `Projected cash shortfall on ${firstNeg.date}`,
      message: `Scheduled outflows may pull funds to ${fmt(firstNeg.balance)} without new collections or sales.`,
      page: "Cash-flow planner",
      actionLabel: "Inspect schedule",
      source: "background-engine",
    });
  }

  // 5. Overdue purchase orders & tasks
  const overdueOrders = (s.orders ?? []).filter(
    (o) => (o.status === "ordered" || o.status === "partial") && o.expected < asOf,
  );
  if (overdueOrders.length) {
    alerts.push({
      fingerprint: `orders-overdue:${overdueOrders.map((o) => o.id).sort().join(",")}`,
      category: "orders",
      severity: "warning",
      title: `${overdueOrders.length} overdue supplier order${overdueOrders.length === 1 ? "" : "s"}`,
      message: `Expected delivery date has passed for ${overdueOrders.map((o) => o.number).slice(0, 3).join(", ")}. Receive or cancel to keep incoming stock accurate.`,
      page: "Purchase orders",
      actionLabel: "Review orders",
      source: "background-engine",
    });
  }

  const overdueTasks = (s.tasks ?? []).filter((t) => !t.done && t.dueDate < asOf);
  if (overdueTasks.length) {
    alerts.push({
      fingerprint: `tasks-overdue:${overdueTasks.length}:${asOf}`,
      category: "orders",
      severity: "info",
      title: `${overdueTasks.length} overdue shop task${overdueTasks.length === 1 ? "" : "s"}`,
      message: `Next up: ${overdueTasks[0].title} (due ${overdueTasks[0].dueDate}).`,
      page: "Operations desk",
      actionLabel: "Open Operations desk",
      source: "background-engine",
    });
  }

  // 6. Receivables & payables attention
  if (m.customerDues > 0) {
    const topCustomer = [...s.parties]
      .filter((p) => p.kind === "customer" && p.due > 0)
      .sort((a, b) => b.due - a.due)[0];
    if (topCustomer && m.customerDues >= 50000) {
      alerts.push({
        fingerprint: `dues-cust:${Math.round(m.customerDues / 50000)}`,
        category: "dues",
        severity: "info",
        title: `${fmt(m.customerDues)} in customer receivables`,
        message: `Largest balance: ${topCustomer.name} (${fmt(topCustomer.due)}). Copy a payment reminder draft from Customers & suppliers.`,
        page: "Customers & suppliers",
        actionLabel: "View dues",
        source: "background-engine",
      });
    }
  }

  // 7. Anomaly check: heavy discounts or recent revenue dip
  const recent7 = s.events.filter(
    (e) =>
      e.type === "sale" &&
      e.at.slice(0, 10) >= shift(-7, asOf) &&
      e.at.slice(0, 10) <= asOf,
  );
  const heavyDiscounts = recent7.filter((e) => {
    const gross = e.lines.reduce((a, l) => a + l.price * l.qty, 0);
    return gross > 0 && (e.discount ?? 0) / gross >= 0.15;
  });
  if (heavyDiscounts.length) {
    alerts.push({
      fingerprint: `disc-anomaly:${heavyDiscounts.map((e) => e.id).sort().join(",")}`,
      category: "profit",
      severity: "warning",
      title: `${heavyDiscounts.length} recent bill${heavyDiscounts.length === 1 ? "" : "s"} had 15%+ discount`,
      message: `High invoice discounts reduce gross margin. Review recent invoices to verify intentional promotions.`,
      page: "Invoices & returns",
      actionLabel: "Inspect invoices",
      source: "background-engine",
    });
  }

  const prev21 = s.events.filter(
    (e) =>
      e.type === "sale" &&
      e.at.slice(0, 10) >= shift(-28, asOf) &&
      e.at.slice(0, 10) < shift(-7, asOf),
  );
  const recentRev = recent7.reduce((a, e) => a + (e.subtotal ?? e.total), 0);
  const weeklyBaseline =
    prev21.reduce((a, e) => a + (e.subtotal ?? e.total), 0) / 3;
  if (weeklyBaseline >= 100000 && recentRev < weeklyBaseline * 0.7) {
    const dropPct = Math.round(((weeklyBaseline - recentRev) / weeklyBaseline) * 100);
    alerts.push({
      fingerprint: `rev-dip:${asOf}:${Math.round(dropPct / 5)}`,
      category: "profit",
      severity: "warning",
      title: `Weekly sales are down ${dropPct}% vs 3-week pace`,
      message: `Last 7 days recorded ${fmt(recentRev)} against a prior weekly average of ${fmt(weeklyBaseline)}. Check stockouts and seasonal shifts in AI insights.`,
      page: "AI insights",
      actionLabel: "Open AI insights",
      source: "background-engine",
    });
  }

  // 8. Loyalty points expiring within 14 days
  if (s.loyalty?.enabled && s.loyaltyEntries?.length) {
    const soonDate = shift(14, asOf);
    const expiringPts = s.loyaltyEntries
      .filter(
        (e) =>
          e.type === "earned" &&
          (e.remaining ?? 0) > 0 &&
          e.expiresAt &&
          e.expiresAt.slice(0, 10) >= asOf &&
          e.expiresAt.slice(0, 10) <= soonDate,
      )
      .reduce((a, e) => a + (e.remaining ?? 0), 0);
    if (expiringPts > 0) {
      alerts.push({
        fingerprint: `loyalty-exp:${expiringPts}:${soonDate}`,
        category: "loyalty",
        severity: "info",
        title: `${expiringPts} loyalty points expiring within 14 days`,
        message: `Remind eligible customers to redeem their points at POS before they lapse.`,
        page: "Customer loyalty",
        actionLabel: "Open Loyalty",
        source: "background-engine",
      });
    }
  }

  return alerts;
}

export function applyAutopilotScan(
  s: State,
  options: { force?: boolean; asOf?: string } = {},
) {
  const started = Date.now();
  const ap = initAutopilot(s);
  const asOf = options.asOf ?? day();
  const candidates = analyzeShopState(s, asOf);

  // Check if alert set actually changed compared to existing active alerts
  const existingByFp = new Map(ap.alerts.map((a) => [a.fingerprint, a]));
  const candidateFps = new Set(candidates.map((c) => c.fingerprint));
  const previousActiveFps = new Set(
    ap.alerts.filter((a) => a.source === "background-engine").map((a) => a.fingerprint),
  );
  const alertsChanged =
    candidates.some((c) => !existingByFp.has(c.fingerprint)) ||
    [...previousActiveFps].some((fp) => !candidateFps.has(fp));

  // Auto-expire loyalty points if enabled
  let loyaltyExpired = 0;
  if (ap.settings.autoExpireLoyalty && s.loyalty?.enabled) {
    try {
      loyaltyExpired = expireLoyalty(s);
    } catch {
      loyaltyExpired = 0;
    }
  }

  // Auto-draft a ProfitShield plan if none is pending and freeCash > 0
  let draftedPlanId: string | undefined;
  if (
    ap.settings.autoDraftPlans &&
    !s.decisions.some((d) => d.status === "pending")
  ) {
    try {
      const plan = planning(structuredClone(s));
      const budget = Math.max(0, Math.floor(plan.freeCash * 0.6));
      if (budget > 0) {
        const draft = recommend(s, budget, 0, 14);
        if (draft.items.some((i: any) => i.qty > 0)) {
          s.decisions.push(draft);
          draftedPlanId = draft.id;
          candidates.unshift({
            fingerprint: `draft-plan:${draft.id}`,
            category: "stock",
            severity: "success",
            title: `Background AI drafted a purchase plan`,
            message: `ProfitShield prepared ${draft.items.filter((i: any) => i.qty > 0).length} restock suggestion${draft.items.filter((i: any) => i.qty > 0).length === 1 ? "" : "s"} for your approval. No money has been spent.`,
            page: "ProfitShield AI",
            actionLabel: "Review draft",
            source: "background-engine",
          });
        }
      }
    } catch {
      // Non-fatal: background draft should never break scans
    }
  }

  const meaningfulChange =
    Boolean(options.force) ||
    alertsChanged ||
    loyaltyExpired > 0 ||
    Boolean(draftedPlanId);

  if (!meaningfulChange && ap.lastRunAt) {
    return { changed: false, alertsFound: candidates.length, loyaltyExpired, draftedPlanId };
  }

  const now = new Date().toISOString();
  const nextAlerts: AutopilotAlert[] = [];
  // Preserve latest AI briefing alert if present
  const existingBriefing = ap.alerts.filter((a) => a.category === "ai-briefing").slice(0, 1);
  nextAlerts.push(...existingBriefing);

  for (const c of candidates) {
    const prev = existingByFp.get(c.fingerprint);
    nextAlerts.push({
      ...c,
      id: prev?.id ?? randomUUID(),
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      acknowledged: prev?.acknowledged ?? false,
    });
  }
  ap.alerts = nextAlerts.slice(0, 40);

  const critical = candidates.filter((c) => c.severity === "critical").length;
  const warnings = candidates.filter((c) => c.severity === "warning").length;
  const parts = [
    candidates.length
      ? `${candidates.length} insight${candidates.length === 1 ? "" : "s"} (${critical} critical, ${warnings} warning)`
      : "No urgent issues detected",
  ];
  if (draftedPlanId) parts.push("drafted ProfitShield plan");
  if (loyaltyExpired > 0) parts.push(`expired ${loyaltyExpired} loyalty pts`);
  const summary = parts.join(" · ");

  ap.lastRunAt = now;
  ap.lastStatus = "ok";
  ap.lastError = null;
  ap.lastSummary = summary;
  ap.runs.unshift({
    id: randomUUID(),
    at: now,
    durationMs: Date.now() - started,
    alertsFound: candidates.length,
    draftedPlanId,
    loyaltyExpired,
    summary,
    status: "ok",
  });
  ap.runs = ap.runs.slice(0, 20);

  return { changed: true, alertsFound: candidates.length, loyaltyExpired, draftedPlanId, summary };
}

export function applyCloudBriefing(
  s: State,
  briefing: { provider: CloudProvider; model?: string; text: string },
) {
  const ap = initAutopilot(s);
  const now = new Date().toISOString();
  ap.lastBriefing = {
    at: now,
    provider: briefing.provider,
    model: briefing.model,
    text: briefing.text,
  };
  ap.alerts = [
    {
      id: randomUUID(),
      fingerprint: `ai-briefing:${now}`,
      category: "ai-briefing" as const,
      severity: "info" as const,
      title: `AI executive briefing (${briefing.provider === "openai" ? "OpenAI" : "Gemini"})`,
      message: briefing.text.slice(0, 240) + (briefing.text.length > 240 ? "…" : ""),
      page: "Connected AI advisor",
      actionLabel: "Read briefing",
      createdAt: now,
      updatedAt: now,
      acknowledged: false,
      source: briefing.provider,
    },
    ...ap.alerts.filter((a) => a.category !== "ai-briefing"),
  ].slice(0, 40);
  if (ap.runs[0]) ap.runs[0].briefingProvider = briefing.provider;
}

export type AutopilotScheduler = {
  runNow: (options?: { force?: boolean; withBriefing?: boolean }) => Promise<void>;
  reschedule: () => void;
  stop: () => void;
  status: () => { running: boolean; lastCheckedAt: string | null; nextRunAt: string | null };
};

export function createAutopilotScheduler(
  store: Awaited<ReturnType<typeof createStore>>,
  options: { startDelayMs?: number } = {},
): AutopilotScheduler {
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let stopped = false;
  let lastCheckedAt: string | null = null;
  let nextRunAt: string | null = null;

  const scheduleNext = async () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    try {
      const s = await store.read();
      const ap = initAutopilot(s);
      if (!ap.settings.enabled) {
        nextRunAt = null;
        return;
      }
      const delayMs =
        Math.min(1440, Math.max(1, ap.settings.intervalMinutes)) * 60000;
      nextRunAt = new Date(Date.now() + delayMs).toISOString();
      timer = setTimeout(() => {
        runNow().catch(() => {});
      }, delayMs);
      timer.unref?.();
    } catch {
      nextRunAt = null;
    }
  };

  const runNow = async (runOpts: { force?: boolean; withBriefing?: boolean } = {}) => {
    if (running || stopped) return;
    running = true;
    try {
      lastCheckedAt = new Date().toISOString();
      const scanResult = await store.transaction(
        (s) => applyAutopilotScan(s, { force: runOpts.force }),
        "Background AI scan completed",
      );

      // Optional cloud executive briefing — strictly opt-in, executed OUTSIDE DB lock
      const snapshot = await store.read();
      const ap = initAutopilot(snapshot);
      const wantsBriefing =
        (runOpts.withBriefing || (ap.settings.cloudBriefing && scanResult.changed)) &&
        ap.settings.cloudBriefing;
      if (wantsBriefing) {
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
              const state = initAutopilot(s);
              state.lastError = e.message ?? "Cloud briefing failed";
            }, "Background AI briefing note");
          }
        }
      }
    } finally {
      running = false;
      await scheduleNext();
    }
  };

  const startDelay = options.startDelayMs ?? 4000;
  nextRunAt = new Date(Date.now() + startDelay).toISOString();
  timer = setTimeout(() => {
    runNow().catch(() => {});
  }, startDelay);
  timer.unref?.();

  return {
    runNow,
    reschedule: () => {
      scheduleNext().catch(() => {});
    },
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      nextRunAt = null;
    },
    status: () => ({ running, lastCheckedAt, nextRunAt }),
  };
}
