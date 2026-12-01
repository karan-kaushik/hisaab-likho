// Derived data for the screens, ported from the read helpers in Python
// app/calculations.py. These gather rows and let money.ts do the money maths;
// the screens only read the results.

import { db, orderRows, type OrderRow, type Product } from "./db";
import { describeActivity, type ChangeAction, type RecordType } from "./activity";
import { pendingBucket, periodRange, todayBounds, type Period, type PendingBucket } from "./dates";
import {
  ingredientTallies,
  isPurchaseUnit,
  mostProfitableHamper,
  type CountUnit,
  profitSummary,
  totalSpend,
  type HamperCandidate,
  type HamperProfit,
  type IngredientTally,
  type ProfitSummary,
  type PurchaseInput,
  type RecipeLine,
} from "./money";

const MODE_LABELS: Record<string, string> = {
  upi: "UPI",
  cash: "Cash",
  bank: "Bank transfer",
  card: "Card",
};

export const CATEGORY_LABELS: Record<string, string> = {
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

// ---------------------------------------------------------------------------
// Hisaab: reports, raw materials and recipes. Gather rows here; the arithmetic
// (profit, unit conversion, costs, shopping list) lives in money.ts.
// ---------------------------------------------------------------------------

/** Every product that has a recipe, as money.ts hamper inputs at latest costs. */
async function hamperCandidates(): Promise<HamperCandidate[]> {
  const [products, recipes, ingredients] = await Promise.all([
    db.products.toArray(),
    db.recipes.toArray(),
    db.ingredients.toArray(),
  ]);
  const ingredientById = new Map(ingredients.map((ing) => [ing.id!, ing]));

  const candidates: HamperCandidate[] = [];
  for (const product of products) {
    const lines: RecipeLine[] = [];
    for (const recipe of recipes) {
      if (recipe.product_id !== product.id) continue;
      const ing = ingredientById.get(recipe.ingredient_id);
      if (!ing) continue;
      lines.push({ quantity: recipe.quantity, latestUnitCost: ing.latest_unit_cost });
    }
    if (lines.length > 0) {
      candidates.push({
        productId: product.id!,
        name: product.name,
        price: product.price,
        lines,
      });
    }
  }
  return candidates;
}

export interface ReportData {
  summary: ProfitSummary; // revenue, collected, pending, costs, profit for the period
  hamper: HamperProfit | null; // most profitable hamper (not limited to the period)
}

/** The Reports screen's numbers for one period. */
export async function reportData(period: Period, now: number = Date.now()): Promise<ReportData> {
  const range = periodRange(period, now);
  const inRange = (ms: number) => ms >= range.start && ms <= range.end;

  const [orders, payments, purchases, expenses, hampers] = await Promise.all([
    db.orders.toArray(),
    db.payments.toArray(),
    db.purchases.toArray(),
    db.expenses.toArray(),
    hamperCandidates(),
  ]);

  const periodOrders = orders.filter((o) => inRange(o.created_at));
  const orderIds = new Set(periodOrders.map((o) => o.id!));

  const summary = profitSummary({
    orders: periodOrders.map((o) => ({
      id: o.id!,
      quantity: o.quantity,
      unitPrice: o.unit_price,
      status: o.status,
    })),
    payments: payments
      .filter((p) => p.order_id != null && orderIds.has(p.order_id))
      .map((p) => ({ orderId: p.order_id, direction: p.direction, amount: p.amount })),
    purchases: purchases.filter((p) => inRange(p.created_at)).map((p) => ({ amount: p.amount })),
    expenses: expenses
      .filter((e) => inRange(e.created_at))
      .map((e) => ({ amount: e.amount, category: e.category })),
  });

  return { summary, hamper: mostProfitableHamper(hampers) };
}

export interface SeasonMaterials {
  totalSpend: number; // all purchases this season, matched or not
  tallies: IngredientTally[]; // bought, used and left per ingredient, by name
}

/** This season's raw-material spend and each ingredient's bought, used and left. */
export async function seasonMaterials(now: number = Date.now()): Promise<SeasonMaterials> {
  const range = periodRange("season", now);
  const inRange = (ms: number) => ms >= range.start && ms <= range.end;

  const [ingredients, purchases, orders, recipes] = await Promise.all([
    db.ingredients.toArray(),
    db.purchases.toArray(),
    db.orders.toArray(),
    db.recipes.toArray(),
  ]);

  const seasonPurchases = purchases.filter((p) => inRange(p.created_at));
  const purchaseInputs: PurchaseInput[] = [];
  for (const p of seasonPurchases) {
    const unit = p.unit;
    if (p.ingredient_id != null && isPurchaseUnit(unit)) {
      purchaseInputs.push({ ingredientId: p.ingredient_id, quantity: p.quantity, unit });
    }
  }

  const tallies = ingredientTallies(
    ingredients.map((ing) => ({
      id: ing.id!,
      name: ing.name,
      unit: ing.unit,
      countedIn: ing.counted_in,
      piecesPerKg: ing.pieces_per_kg,
      latestUnitCost: ing.latest_unit_cost,
    })),
    purchaseInputs,
    orders
      .filter((o) => inRange(o.created_at))
      .map((o) => ({ productId: o.product_id, quantity: o.quantity, status: o.status })),
    recipes.map((r) => ({
      productId: r.product_id,
      ingredientId: r.ingredient_id,
      quantity: r.quantity,
    })),
  );

  tallies.sort((a, b) => a.name.localeCompare(b.name));
  return { totalSpend: totalSpend(seasonPurchases), tallies };
}

/** Hamper types, oldest first, for the recipe screen's product picker. */
export async function productList(): Promise<Product[]> {
  return db.products.orderBy("created_at").toArray();
}

/** Ingredient names already known, for the recipe screen's suggestions. */
export async function ingredientNames(): Promise<string[]> {
  const ingredients = await db.ingredients.toArray();
  return ingredients.map((ing) => ing.name).sort((a, b) => a.localeCompare(b));
}

export interface RecipeRowData {
  name: string;
  quantity: number; // per hamper, in unit
  unit: CountUnit;
}

/** The saved ingredient lines of one hamper's recipe. */
export async function recipeFor(productId: number): Promise<RecipeRowData[]> {
  const [recipes, ingredients] = await Promise.all([
    db.recipes.where("product_id").equals(productId).toArray(),
    db.ingredients.toArray(),
  ]);
  const nameById = new Map(ingredients.map((ing) => [ing.id!, ing.name]));
  return recipes.map((r) => ({
    name: nameById.get(r.ingredient_id) ?? "Ingredient",
    quantity: r.quantity,
    unit: r.unit,
  }));
}

// ---------------------------------------------------------------------------
// Payments on each order, and the activity history.
// ---------------------------------------------------------------------------

export interface PaymentRow {
  id: number;
  orderId: number;
  amount: number;
  mode: string;
  modeLabel: string;
  createdAt: number;
}

/** Each order's payments, oldest first, keyed by order id. */
export async function paymentsByOrder(): Promise<Map<number, PaymentRow[]>> {
  const payments = await db.payments.orderBy("created_at").toArray();
  const byOrder = new Map<number, PaymentRow[]>();
  for (const pay of payments) {
    if (pay.order_id == null) continue;
    const list = byOrder.get(pay.order_id) ?? [];
    list.push({
      id: pay.id!,
      orderId: pay.order_id,
      amount: pay.amount,
      mode: pay.mode,
      modeLabel: MODE_LABELS[pay.mode] ?? pay.mode,
      createdAt: pay.created_at,
    });
    byOrder.set(pay.order_id, list);
  }
  return byOrder;
}

export type HistoryFilter = RecordType | "all";

export interface HistoryItem {
  id: number;
  when: number; // epoch milliseconds
  action: ChangeAction;
  recordType: RecordType;
  summary: string;
}

/** Every activity row, newest first, optionally only one record type. */
export async function activityList(filter: HistoryFilter = "all"): Promise<HistoryItem[]> {
  const rows = await db.activity.orderBy("created_at").reverse().toArray();
  return rows
    .filter((row) => filter === "all" || row.record_type === filter)
    .map((row) => ({
      id: row.id!,
      when: row.created_at,
      action: row.action,
      recordType: row.record_type,
      summary: describeActivity(row),
    }));
}
