// All money maths lives here as plain, pure functions.
// No framework, no AI, no network, no storage — just arithmetic that is easy
// to test. These are ported from the Python hackathon code (app/calculations.py
// and app/save.py) so the numbers match the original app.

/**
 * Balance still owed = total minus the advance already paid.
 *
 * @param total   The full amount for the order.
 * @param advance The amount already paid up front.
 * @returns       The amount still owed (total - advance).
 */
export function balance(total: number, advance: number): number {
  return total - advance;
}

/** An order's value = quantity times the per-unit price. */
export function orderValue(quantity: number, unitPrice: number): number {
  return quantity * unitPrice;
}

// Unit price and total may disagree by up to this many rupees and still "match"
// (guards against float noise, e.g. 9000 vs 1500 x 6).
const AMOUNT_TOLERANCE = 0.5;

export interface OrderAmounts {
  quantity: number;
  unitPrice: number | null;
  total: number | null;
  advance: number;
  balance: number;
  status: "ok" | "conflict" | "missing";
  conflict: {
    unitPrice: number;
    fromUnitPrice: number; // unit price x quantity
    fromTotal: number; // the stated total
  } | null;
}

/**
 * Reconcile an order's unit price and total — the single source of truth for
 * an order's money. Ported from Python `order_amounts`.
 *
 * The caller fills whichever the user said (unit price OR total), never both
 * computed. Here:
 *   - only total + quantity   -> unit price = total / quantity
 *   - only unit price         -> total = unit price x quantity
 *   - both, and they disagree -> status "conflict" (user picks the right total)
 *   - neither                 -> status "missing" (ask for a price)
 * Balance is always total - advance.
 */
export function orderAmounts(
  quantity: number | null,
  unitPrice: number | null,
  total: number | null,
  advance: number | null,
): OrderAmounts {
  const qty = Math.trunc(quantity || 0);
  const adv = advance || 0;
  const hasPrice = unitPrice != null && unitPrice > 0;
  const hasTotal = total != null && total > 0;

  let status: OrderAmounts["status"] = "ok";
  let conflict: OrderAmounts["conflict"] = null;
  let resolvedPrice = hasPrice ? (unitPrice as number) : null;
  let resolvedTotal = hasTotal ? (total as number) : null;

  if (hasPrice && hasTotal) {
    const implied = (unitPrice as number) * qty;
    if (qty > 0 && Math.abs(implied - (total as number)) > AMOUNT_TOLERANCE) {
      // Both were given and they don't match — let the user choose.
      status = "conflict";
      conflict = {
        unitPrice: unitPrice as number,
        fromUnitPrice: implied,
        fromTotal: total as number,
      };
    }
  } else if (hasTotal && !hasPrice) {
    resolvedPrice = qty > 0 ? (total as number) / qty : null;
  } else if (hasPrice && !hasTotal) {
    resolvedTotal = (unitPrice as number) * qty;
  } else {
    status = "missing";
  }

  const totalVal = resolvedTotal != null ? resolvedTotal : 0;
  return {
    quantity: qty,
    unitPrice: resolvedPrice,
    total: resolvedTotal,
    advance: adv,
    balance: totalVal - adv,
    status,
    conflict,
  };
}

/**
 * A minimal view of an order, enough to decide which one a payment lands on.
 * The amount still owing is orderValue(quantity, unitPrice) - paid.
 */
export interface PayableOrder {
  id: number;
  quantity: number;
  unitPrice: number;
  status: string; // pending | completed | cancelled
  createdAt: number; // epoch milliseconds
  paid: number; // money already received against this order
}

/**
 * Pick the customer's oldest order that still has money owing on it — the
 * order a received payment should reduce. Ported from Python
 * `oldest_unpaid_order`. Pure: the caller runs the Dexie transaction and
 * reads/writes the rows; this only decides the target.
 *
 * Returns the order id, or null when nothing is owed.
 */
export function oldestUnpaidOrderId(orders: PayableOrder[]): number | null {
  const sorted = [...orders].sort((a, b) => a.createdAt - b.createdAt);
  for (const order of sorted) {
    if (order.status === "cancelled") continue;
    if (orderValue(order.quantity, order.unitPrice) - order.paid > 0) {
      return order.id;
    }
  }
  return null;
}

export interface PaymentAllocation {
  orderId: number;
  amount: number;
}

export interface PaymentPlan {
  allocations: PaymentAllocation[]; // one entry per order the payment touches
  leftover: number; // money not needed because every order is already settled
}

/**
 * Spread a received payment across a customer's orders, oldest first. Each
 * order is cleared before the next one gets anything, so a part-payment lands
 * on the oldest order and the remainder flows to the next. Cancelled orders are
 * skipped. Pure: the caller reads the rows and writes the payments.
 */
export function allocatePayment(orders: PayableOrder[], amount: number): PaymentPlan {
  const sorted = [...orders].sort((a, b) => a.createdAt - b.createdAt);
  const allocations: PaymentAllocation[] = [];
  let remaining = amount;

  for (const order of sorted) {
    if (remaining <= 0) break;
    if (order.status === "cancelled") continue;
    const owed = orderValue(order.quantity, order.unitPrice) - order.paid;
    if (owed <= 0) continue;
    const take = Math.min(owed, remaining);
    allocations.push({ orderId: order.id, amount: take });
    remaining -= take;
  }

  return { allocations, leftover: Math.max(remaining, 0) };
}

export interface ProfitInput {
  // Non-cancelled orders contribute revenue = quantity x unitPrice.
  orders: { id: number; quantity: number; unitPrice: number; status: string }[];
  // Only "in" payments count as money collected, capped per order at its value.
  payments: { orderId: number | null; direction: "in" | "out"; amount: number }[];
  purchases: { amount: number }[]; // raw-material spend
  expenses: { amount: number; category: "labor" | "delivery" | "other" }[];
}

export interface ProfitSummary {
  revenue: number;
  collected: number;
  pending: number;
  material: number;
  labor: number;
  delivery: number;
  other: number;
  costs: number;
  profit: number;
  profitPct: number;
}

/**
 * Profit summary over a set of rows — ported from Python `season_report`'s
 * arithmetic (bar widths left to the UI). Pure: the caller filters rows to the
 * period it wants, this just reduces them.
 *
 * revenue  = sum of non-cancelled order values
 * collected= in-payments, each capped at its order's value
 * costs    = raw material (purchases) + labour + delivery + other expenses
 * profit   = revenue - costs
 */
export function profitSummary(input: ProfitInput): ProfitSummary {
  const paidByOrder = new Map<number, number>();
  for (const pay of input.payments) {
    if (pay.direction === "in" && pay.orderId != null) {
      paidByOrder.set(pay.orderId, (paidByOrder.get(pay.orderId) || 0) + pay.amount);
    }
  }

  let revenue = 0;
  let collected = 0;
  for (const order of input.orders) {
    if (order.status === "cancelled") continue;
    const value = orderValue(order.quantity, order.unitPrice);
    const paid = Math.min(paidByOrder.get(order.id) || 0, value); // cap at value
    revenue += value;
    collected += paid;
  }
  const pending = revenue - collected;

  const material = input.purchases.reduce((sum, p) => sum + p.amount, 0);
  let labor = 0;
  let delivery = 0;
  let other = 0;
  for (const ex of input.expenses) {
    if (ex.category === "labor") labor += ex.amount;
    else if (ex.category === "delivery") delivery += ex.amount;
    else other += ex.amount;
  }

  const costs = material + labor + delivery + other;
  const profit = revenue - costs;
  const profitPct = revenue > 0 ? (profit / revenue) * 100 : 0;

  return {
    revenue,
    collected,
    pending,
    material,
    labor,
    delivery,
    other,
    costs,
    profit,
    profitPct: Math.round(profitPct * 10) / 10,
  };
}

// ---------------------------------------------------------------------------
// Units, ingredient costs and recipes (Hisaab: raw materials and hampers).
// Mass is converted through grams; counts are pieces. An ingredient's cost is
// stored per its base unit: kilograms for mass, pieces for count.
// ---------------------------------------------------------------------------

export type Unit = "grams" | "kilograms" | "pieces";

export const UNITS: Unit[] = ["grams", "kilograms", "pieces"];

// How many grams (for mass) or pieces (for count) one unit holds.
const UNIT_FACTOR: Record<Unit, number> = { grams: 1, kilograms: 1000, pieces: 1 };
const UNIT_FAMILY: Record<Unit, "mass" | "count"> = {
  grams: "mass",
  kilograms: "mass",
  pieces: "count",
};

/** True when a stored string is one of the units we know. */
export function isUnit(value: string | null | undefined): value is Unit {
  return value === "grams" || value === "kilograms" || value === "pieces";
}

/** True when two units measure the same kind of thing (mass or count). */
export function sameUnitFamily(a: Unit, b: Unit): boolean {
  return UNIT_FAMILY[a] === UNIT_FAMILY[b];
}

/** The unit an ingredient is stored in: kilograms for mass, pieces for count. */
export function baseUnitFor(unit: Unit): Unit {
  return UNIT_FAMILY[unit] === "mass" ? "kilograms" : "pieces";
}

/**
 * Convert a quantity between two units of the same kind, e.g. 500 grams to
 * 0.5 kilograms. Throws when no conversion exists (grams to pieces).
 */
export function convertQuantity(quantity: number, from: Unit, to: Unit): number {
  if (!sameUnitFamily(from, to)) {
    throw new Error(`Cannot convert ${from} to ${to}`);
  }
  return (quantity * UNIT_FACTOR[from]) / UNIT_FACTOR[to];
}

/** Cost of one base unit (kg or piece) implied by a purchase. */
export function unitCostOf(amount: number, quantity: number, unit: Unit): number {
  const inBase = convertQuantity(quantity, unit, baseUnitFor(unit));
  return inBase > 0 ? amount / inBase : 0;
}

/** One ingredient line of a hamper recipe, with the ingredient's latest cost. */
export interface RecipeLine {
  quantity: number; // per hamper, in `unit`
  unit: Unit;
  ingredientUnit: Unit; // the unit the ingredient's cost is stored in
  unitCost: number; // latest cost per ingredientUnit
}

/** Cost of one hamper's worth of one ingredient. */
export function recipeLineCost(line: RecipeLine): number {
  return convertQuantity(line.quantity, line.unit, line.ingredientUnit) * line.unitCost;
}

/** Recipe cost per hamper: the sum of its ingredient lines. */
export function recipeCost(lines: RecipeLine[]): number {
  return lines.reduce((sum, line) => sum + recipeLineCost(line), 0);
}

export interface HamperCandidate {
  productId: number;
  name: string;
  price: number; // selling price
  lines: RecipeLine[];
}

export interface HamperProfit {
  productId: number;
  name: string;
  price: number;
  cost: number; // recipe cost per hamper
  profit: number; // selling price minus recipe cost
}

/** Selling price minus recipe cost for each hamper. */
export function hamperProfits(hampers: HamperCandidate[]): HamperProfit[] {
  return hampers.map((hamper) => {
    const cost = recipeCost(hamper.lines);
    return {
      productId: hamper.productId,
      name: hamper.name,
      price: hamper.price,
      cost,
      profit: hamper.price - cost,
    };
  });
}

/**
 * The hamper with the largest profit per hamper (selling price minus recipe
 * cost), or null when there are none. On a tie, the first one wins.
 */
export function mostProfitableHamper(hampers: HamperCandidate[]): HamperProfit | null {
  let best: HamperProfit | null = null;
  for (const hamper of hamperProfits(hampers)) {
    if (best === null || hamper.profit > best.profit) best = hamper;
  }
  return best;
}

/** Each value as a percentage of the largest, for bar widths (0 to 100). */
export function barPercents(values: number[]): number[] {
  const max = Math.max(0, ...values);
  return values.map((value) => (max > 0 ? Math.max(0, (value / max) * 100) : 0));
}

/** Total of purchase amounts (raw-material spend). */
export function totalSpend(purchases: { amount: number }[]): number {
  return purchases.reduce((sum, purchase) => sum + purchase.amount, 0);
}

export interface IngredientInput {
  id: number;
  name: string;
  unit: Unit; // base unit
  latestUnitCost: number;
}

export interface PurchaseInput {
  ingredientId: number | null;
  quantity: number;
  unit: Unit;
}

export interface OrderInput {
  productId: number | null;
  quantity: number;
  status: string; // pending | completed | cancelled
}

export interface RecipeInput {
  productId: number;
  ingredientId: number;
  quantity: number; // per hamper
  unit: Unit;
}

// Leftover above this share of what was bought is flagged in orange.
export const LEFTOVER_ALERT_SHARE = 0.15;

export interface IngredientTally {
  ingredientId: number;
  name: string;
  unit: Unit; // base unit
  latestUnitCost: number;
  bought: number; // in the base unit
  used: number; // order quantity x recipe quantity, in the base unit
  left: number; // bought minus used
  usedPct: number; // 0 to 100, for the progress bar
  overstocked: boolean; // more than LEFTOVER_ALERT_SHARE left over
}

/**
 * Bought, used and left for each ingredient. Cancelled orders are skipped.
 * Purchases and recipe lines are converted into the ingredient's base unit.
 */
export function ingredientTallies(
  ingredients: IngredientInput[],
  purchases: PurchaseInput[],
  orders: OrderInput[],
  recipes: RecipeInput[],
): IngredientTally[] {
  const byId = new Map(ingredients.map((ing) => [ing.id, ing]));
  const bought = new Map<number, number>();
  const used = new Map<number, number>();

  for (const purchase of purchases) {
    const ing = purchase.ingredientId != null ? byId.get(purchase.ingredientId) : undefined;
    if (!ing || !sameUnitFamily(purchase.unit, ing.unit)) continue;
    const qty = convertQuantity(purchase.quantity, purchase.unit, ing.unit);
    bought.set(ing.id, (bought.get(ing.id) || 0) + qty);
  }

  for (const order of orders) {
    if (order.status === "cancelled" || order.productId == null) continue;
    for (const recipe of recipes) {
      if (recipe.productId !== order.productId) continue;
      const ing = byId.get(recipe.ingredientId);
      if (!ing || !sameUnitFamily(recipe.unit, ing.unit)) continue;
      const perHamper = convertQuantity(recipe.quantity, recipe.unit, ing.unit);
      used.set(ing.id, (used.get(ing.id) || 0) + order.quantity * perHamper);
    }
  }

  return ingredients.map((ing) => {
    const boughtQty = bought.get(ing.id) || 0;
    const usedQty = used.get(ing.id) || 0;
    const left = boughtQty - usedQty;
    return {
      ingredientId: ing.id,
      name: ing.name,
      unit: ing.unit,
      latestUnitCost: ing.latestUnitCost,
      bought: boughtQty,
      used: usedQty,
      left,
      usedPct: boughtQty > 0 ? Math.min((usedQty / boughtQty) * 100, 100) : 0,
      overstocked: boughtQty > 0 && left > boughtQty * LEFTOVER_ALERT_SHARE,
    };
  });
}

/** Multiplier for next season's planned growth, e.g. 20 gives 1.2. */
export function growthFactor(growthPercent: number): number {
  return 1 + growthPercent / 100;
}

export interface ShoppingRow {
  ingredientId: number;
  name: string;
  unit: Unit;
  needed: number; // used x growth, minus what is left (never below zero)
  unitCost: number; // latest cost per unit
  estimatedCost: number; // needed x latest unit cost
}

export interface ShoppingList {
  rows: ShoppingRow[];
  total: number;
}

/** What to buy next season: used x growth minus left, costed at the latest unit cost. */
export function shoppingList(tallies: IngredientTally[], growthPercent: number): ShoppingList {
  const factor = growthFactor(growthPercent);
  const rows = tallies.map((tally) => {
    const needed = Math.max(tally.used * factor - tally.left, 0);
    return {
      ingredientId: tally.ingredientId,
      name: tally.name,
      unit: tally.unit,
      needed,
      unitCost: tally.latestUnitCost,
      estimatedCost: needed * tally.latestUnitCost,
    };
  });
  const total = rows.reduce((sum, row) => sum + row.estimatedCost, 0);
  return { rows, total };
}
