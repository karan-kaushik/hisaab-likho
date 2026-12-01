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
