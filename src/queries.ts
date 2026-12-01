// Derived data for the screens, ported from the read helpers in Python
// app/calculations.py. These gather rows and let money.ts do the money maths;
// the screens only read the results.

import { db, orderRows, type OrderRow } from "./db";
import { pendingBucket, todayBounds, type PendingBucket } from "./dates";

const MODE_LABELS: Record<string, string> = {
  upi: "UPI",
  cash: "Cash",
  bank: "Bank transfer",
  card: "Card",
};

const CATEGORY_LABELS: Record<string, string> = {
  labor: "Labour",
  delivery: "Delivery",
  other: "Other",
};

export interface HomeSummary {
  ordersToday: number;
  moneyIn: number;
  moneyOut: number;
  pending: number;
}

/** The four Home summary-card numbers for today (IST). */
export async function homeSummary(now: number = Date.now()): Promise<HomeSummary> {
  const { start, end } = todayBounds(now);
  const inRange = (ms: number) => ms >= start && ms <= end;

  const [orders, payments, purchases, expenses, rows] = await Promise.all([
    db.orders.toArray(),
    db.payments.toArray(),
    db.purchases.toArray(),
    db.expenses.toArray(),
    orderRows(),
  ]);

  const ordersToday = orders.filter((o) => inRange(o.created_at)).length;

  const moneyIn = payments
    .filter((p) => p.direction === "in" && inRange(p.created_at))
    .reduce((sum, p) => sum + p.amount, 0);

  const moneyOutPayments = payments
    .filter((p) => p.direction === "out" && inRange(p.created_at))
    .reduce((sum, p) => sum + p.amount, 0);
  const moneyOutPurchases = purchases
    .filter((p) => inRange(p.created_at))
    .reduce((sum, p) => sum + p.amount, 0);
  const moneyOutExpenses = expenses
    .filter((e) => inRange(e.created_at))
    .reduce((sum, e) => sum + e.amount, 0);

  // Outstanding "baaki": positive balances across all live orders.
  const pending = rows.reduce((sum, r) => (r.balance > 0 ? sum + r.balance : sum), 0);

  return {
    ordersToday,
    moneyIn,
    moneyOut: moneyOutPayments + moneyOutPurchases + moneyOutExpenses,
    pending,
  };
}

export interface ActivityItem {
  direction: "in" | "out";
  title: string;
  subtitle: string;
  amount: number;
  when: number;
}

/** Today's money movements (payments + purchases + expenses), newest first. */
export async function recentActivity(limit = 12, now: number = Date.now()): Promise<ActivityItem[]> {
  const { start, end } = todayBounds(now);
  const inRange = (ms: number) => ms >= start && ms <= end;

  const [payments, purchases, expenses, orders, customers, products] = await Promise.all([
    db.payments.toArray(),
    db.purchases.toArray(),
    db.expenses.toArray(),
    db.orders.toArray(),
    db.customers.toArray(),
    db.products.toArray(),
  ]);

  const orderById = new Map(orders.map((o) => [o.id!, o]));
  const customerById = new Map(customers.map((c) => [c.id!, c]));
  const productById = new Map(products.map((p) => [p.id!, p]));

  const feed: ActivityItem[] = [];

  for (const pay of payments) {
    if (!inRange(pay.created_at)) continue;
    let title = "Payment";
    const order = pay.order_id != null ? orderById.get(pay.order_id) : undefined;
    if (order) {
      const customer = order.customer_id != null ? customerById.get(order.customer_id) : undefined;
      const product = order.product_id != null ? productById.get(order.product_id) : undefined;
      if (customer && product) title = `${customer.name} · ${product.name}`;
      else if (customer) title = customer.name;
    }
    feed.push({
      direction: pay.direction,
      title,
      subtitle: MODE_LABELS[pay.mode] ?? pay.mode,
      amount: pay.amount,
      when: pay.created_at,
    });
  }

  for (const pur of purchases) {
    if (!inRange(pur.created_at)) continue;
    const qtyLabel = pur.unit ? `${pur.quantity} ${pur.unit}` : String(pur.quantity);
    feed.push({
      direction: "out",
      title: `${pur.item} · ${qtyLabel}`,
      subtitle: "Raw material",
      amount: pur.amount,
      when: pur.created_at,
    });
  }

  for (const ex of expenses) {
    if (!inRange(ex.created_at)) continue;
    feed.push({
      direction: "out",
      title: ex.note ?? CATEGORY_LABELS[ex.category] ?? "Expense",
      subtitle: CATEGORY_LABELS[ex.category] ?? "Expense",
      amount: ex.amount,
      when: ex.created_at,
    });
  }

  feed.sort((a, b) => b.when - a.when);
  return feed.slice(0, limit);
}

export interface OrderCounts {
  all: number;
  toMake: number;
  delivered: number;
}

export interface OrderList {
  rows: OrderRow[];
  counts: OrderCounts;
}

export type OrderFilter = "all" | "to_make" | "delivered";

/** All order cards plus the three filter-chip counts, for the Orders screen. */
export async function orderList(which: OrderFilter = "all"): Promise<OrderList> {
  const rows = await orderRows();
  const counts: OrderCounts = {
    all: rows.length,
    toMake: rows.filter((r) => !r.delivered).length,
    delivered: rows.filter((r) => r.delivered).length,
  };

  let shown = rows;
  if (which === "to_make") shown = rows.filter((r) => !r.delivered);
  else if (which === "delivered") shown = rows.filter((r) => r.delivered);

  return { rows: shown, counts };
}

export interface PendingGroup {
  key: PendingBucket;
  label: string;
  rows: OrderRow[];
}

const BUCKET_LABELS: Record<PendingBucket, string> = {
  overdue: "Overdue",
  today: "Today",
  this_week: "This week",
  later: "Later",
};

const BUCKET_ORDER: PendingBucket[] = ["overdue", "today", "this_week", "later"];

/**
 * Undelivered orders sorted by delivery date, grouped by urgency. Empty groups
 * are dropped. Matches Python pending_groups (undated orders sort last).
 */
export async function pendingGroups(now: number = Date.now()): Promise<PendingGroup[]> {
  const rows = (await orderRows()).filter((r) => !r.delivered);

  rows.sort((a, b) => {
    // Undated orders sort last; dated ones by their date.
    if (a.deliveryDate == null && b.deliveryDate == null) return 0;
    if (a.deliveryDate == null) return 1;
    if (b.deliveryDate == null) return -1;
    return a.deliveryDate - b.deliveryDate;
  });

  const buckets: Record<PendingBucket, OrderRow[]> = {
    overdue: [],
    today: [],
    this_week: [],
    later: [],
  };
  for (const row of rows) {
    buckets[pendingBucket(row.deliveryDate, now)].push(row);
  }

  return BUCKET_ORDER.filter((key) => buckets[key].length > 0).map((key) => ({
    key,
    label: BUCKET_LABELS[key],
    rows: buckets[key],
  }));
}

export interface CustomerBalance {
  customerId: number | null;
  customer: string;
  balance: number;
  orders: number;
}

export interface Balances {
  total: number;
  items: CustomerBalance[];
}

/** Total still owed plus one entry per customer who owes, biggest first. */
export async function balancesByCustomer(): Promise<Balances> {
  const rows = await orderRows();
  const byCustomer = new Map<number | string, CustomerBalance>();

  for (const row of rows) {
    if (row.balance <= 0) continue;
    // Group by customer id; fall back to the name only for orphaned orders.
    const key = row.customerId ?? row.customer;
    const entry = byCustomer.get(key) ?? {
      customerId: row.customerId,
      customer: row.customer,
      balance: 0,
      orders: 0,
    };
    entry.balance += row.balance;
    entry.orders += 1;
    byCustomer.set(key, entry);
  }

  const items = [...byCustomer.values()].sort((a, b) => b.balance - a.balance);
  const total = items.reduce((sum, e) => sum + e.balance, 0);
  return { total, items };
}
