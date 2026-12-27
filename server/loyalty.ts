import { randomUUID } from "node:crypto";
import type { Party, State } from "./domain.ts";

const today = () => new Date().toISOString().slice(0, 10);
const shift = (days: number, from = today()) =>
  new Date(new Date(from + "T00:00:00Z").getTime() + days * 86400000)
    .toISOString()
    .slice(0, 10);

export type LoyaltySettings = {
  enabled: boolean;
  earnSpend: number;
  earnPoints: number;
  redeemPoints: number;
  redeemValue: number;
  expiryDays: number;
};

export type LoyaltyEntry = {
  id: string;
  partyId: string;
  type: "earned" | "redeemed" | "expired" | "return" | "restored";
  points: number;
  remaining?: number;
  at: string;
  expiresAt?: string;
  saleId?: string;
  note: string;
};

export const defaultLoyalty: LoyaltySettings = {
  enabled: true,
  earnSpend: 10000,
  earnPoints: 1,
  redeemPoints: 100,
  redeemValue: 5000,
  expiryDays: 365,
};

export function initLoyalty(s: State) {
  s.loyalty ??= { ...defaultLoyalty };
  s.loyaltyEntries ??= [];
  s.parties
    .filter((p) => p.kind === "customer")
    .forEach((p) => (p.loyaltyPoints ??= 0));
}

function customer(s: State, partyId: string) {
  const p = s.parties.find((x) => x.id === partyId && x.kind === "customer");
  if (!p) throw Error("Choose a registered customer for loyalty rewards");
  if (!p.phone?.trim())
    throw Error("Add the customer's mobile number before using loyalty rewards");
  p.loyaltyPoints ??= 0;
  return p;
}

function add(s: State, entry: Omit<LoyaltyEntry, "id" | "at">) {
  const value: LoyaltyEntry = {
    ...entry,
    id: randomUUID(),
    at: new Date().toISOString(),
  };
  s.loyaltyEntries!.push(value);
  return value;
}

export function expireLoyalty(s: State, at = today()) {
  initLoyalty(s);
  let expired = 0;
  for (const entry of s.loyaltyEntries!) {
    if (
      entry.type !== "earned" ||
      !entry.remaining ||
      !entry.expiresAt ||
      entry.expiresAt >= at
    )
      continue;
    const p = s.parties.find((x) => x.id === entry.partyId);
    if (!p) continue;
    const points = entry.remaining;
    entry.remaining = 0;
    p.loyaltyPoints = (p.loyaltyPoints ?? 0) - points;
    add(s, {
      partyId: p.id,
      type: "expired",
      points: -points,
      saleId: entry.saleId,
      note: `Reward points expired from ${entry.expiresAt}`,
    });
    expired += points;
  }
  return expired;
}

export function loyaltyDiscount(s: State, partyId: string | undefined, points: number) {
  if (!points) return 0;
  initLoyalty(s);
  const rules = s.loyalty!;
  if (!rules.enabled) throw Error("The loyalty program is currently disabled");
  if (!partyId) throw Error("Choose a registered customer to redeem points");
  const p = customer(s, partyId);
  expireLoyalty(s);
  if (!Number.isInteger(points) || points < rules.redeemPoints)
    throw Error(`Redeem at least ${rules.redeemPoints} points`);
  if (points % rules.redeemPoints)
    throw Error(`Redeem points in blocks of ${rules.redeemPoints}`);
  if ((p.loyaltyPoints ?? 0) < points) throw Error("Customer does not have enough reward points");
  return (points / rules.redeemPoints) * rules.redeemValue;
}

export function redeemLoyalty(s: State, partyId: string, points: number, saleId: string) {
  if (!points) return;
  const p = customer(s, partyId);
  let left = points;
  const credits = s.loyaltyEntries!
    .filter(
      (e) => e.partyId === partyId && e.type === "earned" && (e.remaining ?? 0) > 0,
    )
    .sort((a, b) => (a.expiresAt ?? "").localeCompare(b.expiresAt ?? ""));
  for (const credit of credits) {
    const take = Math.min(left, credit.remaining ?? 0);
    credit.remaining = (credit.remaining ?? 0) - take;
    left -= take;
    if (!left) break;
  }
  if (left) throw Error("Reward-point balance changed; refresh and try again");
  p.loyaltyPoints = (p.loyaltyPoints ?? 0) - points;
  add(s, { partyId, type: "redeemed", points: -points, saleId, note: "Reward points redeemed at checkout" });
}

export function earnLoyalty(s: State, partyId: string | undefined, eligibleSpend: number, saleId: string) {
  initLoyalty(s);
  const rules = s.loyalty!;
  if (!rules.enabled || !partyId) return 0;
  const p = customer(s, partyId);
  const points = Math.floor(eligibleSpend / rules.earnSpend) * rules.earnPoints;
  if (!points) return 0;
  p.loyaltyPoints = (p.loyaltyPoints ?? 0) + points;
  add(s, {
    partyId,
    type: "earned",
    points,
    remaining: points,
    saleId,
    expiresAt: shift(rules.expiryDays),
    note: `Earned from purchase of ${(eligibleSpend / 100).toFixed(2)} INR before tax`,
  });
  return points;
}

export function reverseLoyalty(s: State, sale: any) {
  if (!sale.partyId || !(sale.loyaltyPointsEarned || sale.loyaltyPointsRedeemed)) return;
  initLoyalty(s);
  const p = s.parties.find((x) => x.id === sale.partyId && x.kind === "customer");
  if (!p) return;
  const earned = sale.loyaltyPointsEarned ?? 0;
  const redeemed = sale.loyaltyPointsRedeemed ?? 0;
  p.loyaltyPoints = (p.loyaltyPoints ?? 0) - earned + redeemed;
  if (earned)
    add(s, { partyId: p.id, type: "return", points: -earned, saleId: sale.id, note: "Points reversed for returned invoice" });
  if (redeemed)
    add(s, { partyId: p.id, type: "restored", points: redeemed, saleId: sale.id, note: "Redeemed points restored for returned invoice" });
}

export function loyaltyReport(s: State) {
  initLoyalty(s);
  const rules = s.loyalty!;
  const customers = s.parties
    .filter((p) => p.kind === "customer")
    .map((p) => ({
      id: p.id,
      name: p.name,
      phone: p.phone ?? "",
      points: p.loyaltyPoints ?? 0,
      visits: s.events.filter((e) => e.type === "sale" && e.partyId === p.id).length,
      spend: s.events.filter((e) => e.type === "sale" && e.partyId === p.id).reduce((a, e) => a + e.total, 0),
    }))
    .sort((a, b) => b.points - a.points || b.spend - a.spend);
  const expiring = s.loyaltyEntries!
    .filter((e) => e.type === "earned" && (e.remaining ?? 0) > 0 && e.expiresAt && e.expiresAt <= shift(30))
    .map((e) => ({ ...e, customer: s.parties.find((p) => p.id === e.partyId)?.name ?? "Unknown" }));
  return { rules, customers, entries: [...s.loyaltyEntries!].reverse().slice(0, 300), expiring };
}
