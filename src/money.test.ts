import { describe, it, expect } from "vitest";
import {
  balance,
  orderValue,
  orderAmounts,
  oldestUnpaidOrderId,
  profitSummary,
  allocatePayment,
  countedQuantity,
  costPerCountedUnit,
  recipeCost,
  ingredientTallies,
  mostProfitableHamper,
  hamperProfits,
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

describe("countedQuantity", () => {
  it("turns 2 kilograms into 48 pieces at 24 pieces per kilogram", () => {
    expect(countedQuantity(2, "kilograms", "pieces", 24)).toBe(48);
  });

  it("turns 2 kilograms into 2000 grams, with no factor needed", () => {
    expect(countedQuantity(2, "kilograms", "grams", null)).toBe(2000);
  });

  it("keeps a piece count as it is", () => {
    expect(countedQuantity(12, "pieces", "pieces", null)).toBe(12);
  });

  it("blocks a kilogram packed as pieces with no factor until one is given", () => {
    expect(() => countedQuantity(2, "kilograms", "pieces", null)).toThrow("How many pieces in one kilogram?");
    expect(() => countedQuantity(2, "kilograms", "pieces", 0)).toThrow();
    expect(countedQuantity(2, "kilograms", "pieces", 24)).toBe(48);
  });

  it("refuses pieces packed as grams", () => {
    expect(() => countedQuantity(2, "pieces", "grams", null)).toThrow();
  });
});

describe("cost per counted unit and recipe cost", () => {
  it("costs 2 kilograms at ₹1,800 with 24 pieces per kilogram at ₹37.50 per piece", () => {
    const pieces = countedQuantity(2, "kilograms", "pieces", 24);
    expect(pieces).toBe(48);
    expect(costPerCountedUnit(1800, pieces)).toBe(37.5);
  });

  it("costs a recipe of 2 pieces at ₹75 per hamper", () => {
    expect(recipeCost([{ quantity: 2, latestUnitCost: 37.5 }])).toBe(75);
  });

  it("costs 2 kilograms at ₹1,800 as grams at ₹0.90 per gram, so 100 g is ₹90", () => {
    const grams = countedQuantity(2, "kilograms", "grams", null);
    expect(costPerCountedUnit(1800, grams)).toBeCloseTo(0.9);
    expect(recipeCost([{ quantity: 100, latestUnitCost: 0.9 }])).toBeCloseTo(90);
  });
});

describe("ingredientTallies", () => {
  it("counts kilogram purchases packed as pieces in pieces, using the recipe pieces", () => {
    const [chocolate] = ingredientTallies(
      [{ id: 1, name: "Chocolate", unit: "kilograms", countedIn: "pieces", piecesPerKg: 24, latestUnitCost: 37.5 }],
      [{ ingredientId: 1, quantity: 2, unit: "kilograms" }],
      [{ productId: 10, quantity: 5, status: "pending" }],
      [{ productId: 10, ingredientId: 1, quantity: 2 }],
    );
    expect(chocolate.bought).toBe(48);
    expect(chocolate.used).toBe(10);
    expect(chocolate.left).toBe(38);
  });

  it("counts a kilogram purchase even when the ingredient's stored unit is pieces", () => {
    // Chocolate was first saved with a piece unit from a recipe; a kilogram
    // purchase packed as pieces must still count.
    const [chocolate] = ingredientTallies(
      [{ id: 1, name: "Chocolates", unit: "pieces", countedIn: "pieces", piecesPerKg: 24, latestUnitCost: 37.5 }],
      [{ ingredientId: 1, quantity: 2, unit: "kilograms" }],
      [],
      [],
    );
    expect(chocolate.bought).toBe(48);
  });

  it("counts kilogram purchases packed as grams in grams", () => {
    const [almonds] = ingredientTallies(
      [{ id: 2, name: "Almonds", unit: "kilograms", countedIn: "grams", piecesPerKg: null, latestUnitCost: 0.9 }],
      [{ ingredientId: 2, quantity: 2, unit: "kilograms" }],
      [{ productId: 10, quantity: 5, status: "pending" }],
      [{ productId: 10, ingredientId: 2, quantity: 100 }],
    );
    expect(almonds.bought).toBe(2000);
    expect(almonds.used).toBe(500);
    expect(almonds.left).toBe(1500);
  });

  it("leaves out a kilogram packed as pieces while it has no factor", () => {
    const [chocolate] = ingredientTallies(
      [{ id: 1, name: "Chocolate", unit: "kilograms", countedIn: "pieces", piecesPerKg: null, latestUnitCost: 0 }],
      [{ ingredientId: 1, quantity: 2, unit: "kilograms" }],
      [],
      [],
    );
    expect(chocolate.bought).toBe(0);
  });
});

describe("mostProfitableHamper", () => {
  const line = (quantity: number, latestUnitCost: number) => ({ quantity, latestUnitCost });

  it("picks the hamper with the biggest selling price minus recipe cost", () => {
    // Deluxe: price 1500, cost 10 almonds @ 40 (400) + 2 box @ 50 (100) = 500 -> profit 1000
    // Mini:   price 800,  cost 5 almonds @ 40 (200) + 1 box @ 50 (50)    = 250 -> profit 550
    // Gift:   price 1200, cost 20 almonds @ 40 (800) + 1 box @ 50 (50)   = 850 -> profit 350
    const best = mostProfitableHamper([
      { productId: 1, name: "Deluxe", price: 1500, boxCost: 0, lines: [line(10, 40), line(2, 50)] },
      { productId: 2, name: "Mini", price: 800, boxCost: 0, lines: [line(5, 40), line(1, 50)] },
      { productId: 3, name: "Gift", price: 1200, boxCost: 0, lines: [line(20, 40), line(1, 50)] },
    ]);
    expect(best).toEqual({ productId: 1, name: "Deluxe", price: 1500, cost: 500, profit: 1000 });
  });

  it("returns null when there are no hampers", () => {
    expect(mostProfitableHamper([])).toBeNull();
  });
});

describe("hamper box cost", () => {
  it("adds the fixed box cost to each hamper's recipe cost", () => {
    const [deluxe] = hamperProfits([
      { productId: 1, name: "Deluxe", price: 1500, boxCost: 120, lines: [{ quantity: 2, latestUnitCost: 50 }] },
    ]);
    expect(deluxe.cost).toBe(220);
    expect(deluxe.profit).toBe(1280);
  });
});
