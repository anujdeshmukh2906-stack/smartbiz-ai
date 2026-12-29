import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { balances, metrics, mutate, seed, shift } from "../server/domain.ts";
import {
  isValidTimezone,
  professionalAction,
  shopDate,
  upgrade,
} from "../server/professional.ts";
import {
  createOrder,
  nextRecurringDate,
  payObligation,
  planning,
  receiveOrder,
} from "../server/operations.ts";

function fresh() {
  const s = upgrade(seed());
  s.batches = [
    {
      id: "b1",
      productId: "p1",
      code: "B1",
      qty: 10,
      cost: 4000,
      expiry: shift(30),
    },
  ];
  s.events = [];
  s.parties.forEach((p) => (p.due = 0));
  return s;
}

test("partial purchase order receiving updates status, remaining stock commitment, and cash reservation", () => {
  const s = fresh();
  const order = createOrder(s, {
    supplierId: "s1",
    expected: shift(5),
    key: randomUUID(),
    lines: [{ productId: "p1", qty: 10, cost: 5000 }],
  });
  assert.equal(order.status, "ordered");
  const reservedBefore = planning(s).reserved;

  receiveOrder(s, order.id, {
    paid: 10000,
    account: "cash",
    partial: true,
    lines: [{ productId: "p1", qty: 4, code: "PART-1", expiry: shift(60) }],
  });
  assert.equal(order.status, "partial");
  assert.equal(order.lines[0].receivedQty, 4);
  assert.equal(order.receipts?.length, 1);

  // Remaining PO commitment is 6 * 5000 = 30000; supplier due added = 4 * 5000 - 10000 = 10000
  // Net change in reserved = -20000 + 10000 = -10000 (exact cash paid)
  assert.equal(planning(s).reserved, reservedBefore - 10000);

  receiveOrder(s, order.id, {
    paid: 30000,
    account: "bank",
    partial: true,
    lines: [{ productId: "p1", qty: 6, code: "PART-2", expiry: shift(90) }],
  });
  assert.equal(order.status, "received");
  assert.equal(order.lines[0].receivedQty, 10);
  assert.equal(order.receipts?.length, 2);
});

test("recurring planned expenses schedule the next cycle with month-end clamping", () => {
  assert.equal(nextRecurringDate("2026-01-31", "monthly"), "2026-02-28");
  assert.equal(nextRecurringDate("2026-01-31", "quarterly"), "2026-04-30");
  assert.equal(nextRecurringDate("2026-05-01", "weekly"), "2026-05-08");

  const s = fresh();
  s.obligations!.push({
    id: "rent-1",
    title: "Shop rent",
    dueDate: "2026-01-31",
    amount: 100000,
    status: "planned",
    recurrence: "monthly",
  });
  payObligation(s, "rent-1", { account: "bank" });
  const paid = s.obligations!.find((o) => o.id === "rent-1")!;
  assert.equal(paid.status, "paid");
  const next = s.obligations!.find((o) => o.id !== "rent-1")!;
  assert.equal(next.status, "planned");
  assert.equal(next.dueDate, "2026-02-28");
  assert.equal(next.amount, 100000);
  assert.equal(next.recurrence, "monthly");
  assert.equal(next.seriesId, "rent-1");
});

test("partial and credit-sale returns adjust customer dues first and reject over-returns", () => {
  const s = fresh();
  const initialCash = balances(s).cash;
  const sale = mutate(s, "sale", {
    partyId: "c1",
    lines: [{ productId: "p1", qty: 4 }],
    paid: 10000, // 4 * 6800 = 27200 total, 17200 due
    account: "cash",
    discount: 0,
  });
  assert.equal(sale.total, 27200);
  assert.equal(metrics(s).customerDues, 17200);

  // Return 1 unit (6800) -> reduces due from 17200 to 10400, refunds 0 cash
  const ret1 = professionalAction(s, "sale-return-itemized", {
    saleId: sale.id,
    account: "cash",
    note: "Damaged carton",
    lines: [{ productId: "p1", qty: 1 }],
    key: randomUUID(),
  });
  assert.equal(ret1.total, 6800);
  assert.equal(ret1.paid, 0);
  assert.equal(metrics(s).customerDues, 10400);
  assert.equal(balances(s).cash, initialCash + 10000);
  assert.equal(s.batches.find((b) => b.id === "b1")!.qty, 7);

  // Over-return rejected (only 3 left)
  assert.throws(
    () =>
      professionalAction(s, "sale-return-itemized", {
        saleId: sale.id,
        account: "cash",
        note: "Too many",
        lines: [{ productId: "p1", qty: 4 }],
        key: randomUUID(),
      }),
    /exceeds remaining/,
  );

  // Return remaining 3 units (20400) -> clears 10400 due, refunds 10000 cash
  const ret2 = professionalAction(s, "sale-return-itemized", {
    saleId: sale.id,
    account: "cash",
    note: "Cancelled remainder",
    lines: [{ productId: "p1", qty: 3 }],
    key: randomUUID(),
  });
  assert.equal(ret2.total, 20400);
  assert.equal(ret2.paid, 10000);
  assert.equal(metrics(s).customerDues, 0);
  assert.equal(metrics(s).revenue, 0);
  assert.equal(metrics(s).cogs, 0);
  assert.equal(balances(s).cash, initialCash);
  assert.equal(s.batches.find((b) => b.id === "b1")!.qty, 10);
});

test("business timezone validation and formatting work across regions", () => {
  assert.equal(isValidTimezone("Asia/Kolkata"), true);
  assert.equal(isValidTimezone("UTC"), true);
  assert.equal(isValidTimezone("Not/A_Zone"), false);
  assert.match(shopDate("Asia/Kolkata"), /^\d{4}-\d{2}-\d{2}$/);
});
