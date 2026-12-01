import { describe, it, expect } from "vitest";
import {
  balance,
  orderValue,
  orderAmounts,
  oldestUnpaidOrderId,
  profitSummary,
  allocatePayment,
  convertQuantity,
  mostProfitableHamper,
  type PayableOrder,
} from "./money";

// The hackathon branch had no test files, so these port the *expected
// behaviour* of app/calculations.py and app/save.py into Vitest.

describe("balance", () => {
  it("returns total minus advance", () => {
    expect(balance(1500, 500)).toBe(1000);
  });

  it("returns the full total when no advance is paid", () => {
    expect(balance(1500, 0)).toBe(1500);
  });

  it("returns zero when the advance covers the total", () => {
    expect(balance(1500, 1500)).toBe(0);
  });

  it("can go negative when the advance is more than the total", () => {
    expect(balance(1000, 1200)).toBe(-200);
  });
});

describe("orderValue", () => {
  it("multiplies quantity by unit price", () => {
    expect(orderValue(6, 1500)).toBe(9000);
  });
});

describe("orderAmounts", () => {
  it("derives the total from a unit price", () => {
    const r = orderAmounts(6, 1500, null, 0);
    expect(r.status).toBe("ok");
    expect(r.total).toBe(9000);
    expect(r.unitPrice).toBe(1500);
    expect(r.balance).toBe(9000);
  });

  it("derives the unit price from a total", () => {
    const r = orderAmounts(6, null, 9000, 0);
    expect(r.status).toBe("ok");
    expect(r.unitPrice).toBe(1500);
    expect(r.total).toBe(9000);
  });

  it("subtracts the advance from the balance", () => {
    const r = orderAmounts(6, null, 9000, 2000);
    expect(r.advance).toBe(2000);
    expect(r.balance).toBe(7000);
  });

  it("accepts a matching unit price and total within tolerance", () => {
    const r = orderAmounts(6, 1500, 9000, 0);
    expect(r.status).toBe("ok");
    expect(r.conflict).toBeNull();
    expect(r.total).toBe(9000);
  });

  it("flags a conflict when unit price and total disagree", () => {
    const r = orderAmounts(6, 1500, 8000, 0);
    expect(r.status).toBe("conflict");
    expect(r.conflict).toEqual({
      unitPrice: 1500,
      fromUnitPrice: 9000,
      fromTotal: 8000,
    });
  });

  it("reports missing when neither price nor total is given", () => {
    const r = orderAmounts(6, null, null, 0);
    expect(r.status).toBe("missing");
    expect(r.total).toBeNull();
    expect(r.unitPrice).toBeNull();
  });

  it("treats a zero-quantity total as an unresolvable unit price", () => {
    const r = orderAmounts(0, null, 9000, 0);
    expect(r.unitPrice).toBeNull();
  });
});

describe("oldestUnpaidOrderId", () => {
  const make = (over: Partial<PayableOrder> & { id: number }): PayableOrder => ({
    quantity: 1,
    unitPrice: 1000,
    status: "pending",
    createdAt: over.id, // id doubles as the ordering clock in these tests
    paid: 0,
    ...over,
  });

  it("returns the oldest order that still owes money", () => {
    const orders = [
      make({ id: 3 }),
      make({ id: 1, paid: 1000 }), // fully paid, skipped
      make({ id: 2 }),
    ];
    expect(oldestUnpaidOrderId(orders)).toBe(2);
  });

  it("skips cancelled orders", () => {
    const orders = [
      make({ id: 1, status: "cancelled" }),
      make({ id: 2 }),
    ];
    expect(oldestUnpaidOrderId(orders)).toBe(2);
  });

  it("returns null when every order is settled", () => {
    const orders = [
      make({ id: 1, paid: 1000 }),
      make({ id: 2, quantity: 2, unitPrice: 500, paid: 1000 }),
    ];
    expect(oldestUnpaidOrderId(orders)).toBeNull();
  });
});

describe("allocatePayment", () => {
  const make = (over: Partial<PayableOrder> & { id: number }): PayableOrder => ({
    quantity: 1,
    unitPrice: 1000,
    status: "pending",
    createdAt: over.id,
    paid: 0,
    ...over,
  });

  it("applies a part-payment across two orders: oldest cleared first, rest to the next", () => {
    const orders = [
      make({ id: 2, quantity: 2, unitPrice: 1000 }), // newer, owes 2000
      make({ id: 1, quantity: 1, unitPrice: 1000 }), // oldest, owes 1000
    ];
    const plan = allocatePayment(orders, 1500);
    expect(plan.allocations).toEqual([
      { orderId: 1, amount: 1000 }, // oldest order fully cleared
      { orderId: 2, amount: 500 }, // remainder goes to the next order
    ]);
    expect(plan.leftover).toBe(0);
  });

  it("counts money already paid on an order before allocating", () => {
    const orders = [
      make({ id: 1, paid: 600 }), // owes 400
      make({ id: 2 }), // owes 1000
    ];
    const plan = allocatePayment(orders, 500);
    expect(plan.allocations).toEqual([
      { orderId: 1, amount: 400 },
      { orderId: 2, amount: 100 },
    ]);
  });

  it("reports leftover when the payment exceeds everything owed", () => {
    const plan = allocatePayment([make({ id: 1 })], 1200);
    expect(plan.allocations).toEqual([{ orderId: 1, amount: 1000 }]);
    expect(plan.leftover).toBe(200);
  });

  it("skips cancelled orders", () => {
    const plan = allocatePayment([make({ id: 1, status: "cancelled" }), make({ id: 2 })], 300);
    expect(plan.allocations).toEqual([{ orderId: 2, amount: 300 }]);
  });
});

describe("profitSummary", () => {
  it("computes revenue, costs and profit over the rows", () => {
    const summary = profitSummary({
      orders: [
        { id: 1, quantity: 6, unitPrice: 1500, status: "pending" }, // 9000
        { id: 2, quantity: 2, unitPrice: 1000, status: "completed" }, // 2000
        { id: 3, quantity: 1, unitPrice: 5000, status: "cancelled" }, // ignored
      ],
      payments: [
        { orderId: 1, direction: "in", amount: 4000 },
        { orderId: 2, direction: "in", amount: 5000 }, // capped at 2000
        { orderId: null, direction: "out", amount: 999 }, // ignored
      ],
      purchases: [{ amount: 1000 }, { amount: 500 }],
      expenses: [
        { amount: 800, category: "labor" },
        { amount: 300, category: "delivery" },
        { amount: 100, category: "other" },
      ],
    });

    expect(summary.revenue).toBe(11000);
    expect(summary.collected).toBe(6000); // 4000 + capped 2000
    expect(summary.pending).toBe(5000);
    expect(summary.material).toBe(1500);
    expect(summary.labor).toBe(800);
    expect(summary.delivery).toBe(300);
    expect(summary.other).toBe(100);
    expect(summary.costs).toBe(2700);
    expect(summary.profit).toBe(8300);
    expect(summary.profitPct).toBe(75.5);
  });

  it("reports zero profit percentage with no revenue", () => {
    const summary = profitSummary({
      orders: [],
      payments: [],
      purchases: [{ amount: 500 }],
      expenses: [],
    });
    expect(summary.revenue).toBe(0);
    expect(summary.profit).toBe(-500);
    expect(summary.profitPct).toBe(0);
  });
});

describe("convertQuantity", () => {
  it("converts 500 grams to 0.5 kilograms", () => {
    expect(convertQuantity(500, "grams", "kilograms")).toBe(0.5);
  });

  it("converts kilograms to grams", () => {
    expect(convertQuantity(1.5, "kilograms", "grams")).toBe(1500);
  });

  it("keeps pieces as pieces", () => {
    expect(convertQuantity(12, "pieces", "pieces")).toBe(12);
  });

  it("refuses to convert between mass and pieces", () => {
    expect(() => convertQuantity(2, "grams", "pieces")).toThrow();
  });
});

describe("mostProfitableHamper", () => {
  const line = (quantity: number, unit: "grams" | "kilograms" | "pieces", unitCost: number) => ({
    quantity,
    unit,
    ingredientUnit: unit === "pieces" ? ("pieces" as const) : ("kilograms" as const),
    unitCost,
  });

  it("picks the hamper with the biggest selling price minus recipe cost", () => {
    // Deluxe: price 1500, cost 500 g almonds @ 800/kg (400) + 2 pcs box @ 50 (100) = 500 -> profit 1000
    // Mini:   price 800,  cost 250 g almonds @ 800/kg (200) + 1 pc box @ 50 (50)   = 250 -> profit 550
    // Gift:   price 1200, cost 1 kg almonds @ 800/kg (800) + 1 pc box @ 50 (50)    = 850 -> profit 350
    const best = mostProfitableHamper([
      {
        productId: 1,
        name: "Deluxe",
        price: 1500,
        lines: [line(500, "grams", 800), line(2, "pieces", 50)],
      },
      {
        productId: 2,
        name: "Mini",
        price: 800,
        lines: [line(250, "grams", 800), line(1, "pieces", 50)],
      },
      {
        productId: 3,
        name: "Gift",
        price: 1200,
        lines: [line(1, "kilograms", 800), line(1, "pieces", 50)],
      },
    ]);
    expect(best).toEqual({ productId: 1, name: "Deluxe", price: 1500, cost: 500, profit: 1000 });
  });

  it("returns null when there are no hampers", () => {
    expect(mostProfitableHamper([])).toBeNull();
  });
});
