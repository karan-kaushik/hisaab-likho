import Dexie, { type Table, type Transaction } from "dexie";
import { allocatePayment, orderAmounts, orderValue, type PayableOrder } from "./money";
import type { ParsedOrder } from "./parse";

// Local browser database (IndexedDB via Dexie). The tables mirror the Python
// SQLModel models on the `hackathon` branch (app/models.py) — same field names
// and meanings — so the ported money maths behaves the same. Timestamps are
// stored as epoch milliseconds (numbers) rather than Python datetimes.

// Bump this when the table shapes change; Dexie runs the matching .upgrade().
export const SCHEMA_VERSION = 2;

export interface Customer {
  id?: number;
  name: string;
  phone: string | null;
  created_at: number;
}

export interface Product {
  id?: number;
  name: string;
  price: number;
  created_at: number;
}

export interface OrderCustomizations {
  add?: string[];
  remove?: string[];
}

export interface Order {
  id?: number;
  customer_id: number | null;
  product_id: number | null;
  quantity: number;
  unit_price: number;
  customizations: OrderCustomizations | null;
  status: "pending" | "completed" | "cancelled"; // completed = delivered
  delivery_date: number | null; // epoch ms (IST midnight), or null if none
  created_at: number;
}

export interface Payment {
  id?: number;
  order_id: number | null;
  direction: "in" | "out"; // in = received, out = paid
  amount: number;
  mode: string; // cash | upi | card | bank
  created_at: number;
}

export interface Ingredient {
  id?: number;
  name: string;
  unit: string;
  category: string; // dry_fruits | chocolates | baked | packaging | other
  latest_unit_cost: number;
  created_at: number;
}

export interface Recipe {
  id?: number;
  product_id: number;
  ingredient_id: number;
  quantity: number; // per hamper, in the ingredient's unit
}

export interface Purchase {
  id?: number;
  item: string;
  quantity: number;
  unit: string | null;
  ingredient_id: number | null;
  amount: number; // total spent on this purchase
  created_at: number;
}

export interface Expense {
  id?: number;
  amount: number;
  category: "labor" | "delivery" | "other";
  mode: string; // cash | upi | bank | card
  note: string | null;
  created_at: number;
}

// One row per voice/text entry (the Python EntryLog model).
export interface Entry {
  id?: number;
  transcript: string;
  extracted: Record<string, unknown> | null;
  model: string | null;
  language: string; // e.g. hi-IN | en-IN
  created_at: number;
}

class HisaabDatabase extends Dexie {
  customers!: Table<Customer, number>;
  products!: Table<Product, number>;
  orders!: Table<Order, number>;
  payments!: Table<Payment, number>;
  ingredients!: Table<Ingredient, number>;
  recipes!: Table<Recipe, number>;
  purchases!: Table<Purchase, number>;
  expenses!: Table<Expense, number>;
  entries!: Table<Entry, number>;

  constructor() {
    super("hisaab-likho");

    // v1 — the original spike: a single, flat orders table.
    this.version(1).stores({
      orders: "++id, createdAt",
    });

    // v2 — the full model. Redefine orders and add the other eight tables.
    this.version(SCHEMA_VERSION)
      .stores({
        customers: "++id, name, created_at",
        products: "++id, name, created_at",
        orders: "++id, customer_id, product_id, status, delivery_date, created_at",
        payments: "++id, order_id, direction, created_at",
        ingredients: "++id, name, category, created_at",
        recipes: "++id, product_id, ingredient_id, [product_id+ingredient_id]",
        purchases: "++id, ingredient_id, created_at",
        expenses: "++id, category, created_at",
        entries: "++id, created_at",
      })
      .upgrade(migrateV1ToV2);
  }
}

// Carry any v1 spike rows into the v2 shape: each old order becomes a customer
// (deduped by name) plus a new-shape order, and its original text becomes an
// entry. Runs inside Dexie's upgrade transaction.
async function migrateV1ToV2(tx: Transaction): Promise<void> {
  interface LegacyOrder {
    id?: number;
    text?: string;
    customer?: string;
    quantity?: number | null;
    amount?: number | null;
    createdAt?: number;
  }

  const legacy = (await tx.table("orders").toArray()) as LegacyOrder[];
  const customers = tx.table("customers");
  const orders = tx.table("orders");
  const entries = tx.table("entries");
  const nameToId = new Map<string, number>();

  for (const old of legacy) {
    const createdAt = old.createdAt ?? Date.now();
    const name = (old.customer || "Anonymous").trim() || "Anonymous";
    const key = name.toLowerCase();

    let customerId = nameToId.get(key);
    if (customerId === undefined) {
      customerId = (await customers.add({ name, phone: null, created_at: createdAt })) as number;
      nameToId.set(key, customerId);
    }

    const quantity = old.quantity && old.quantity > 0 ? old.quantity : 1;
    const resolved = orderAmounts(quantity, null, old.amount ?? null, 0);

    const migrated: Order = {
      id: old.id,
      customer_id: customerId,
      product_id: null,
      quantity,
      unit_price: resolved.unitPrice ?? 0,
      customizations: null,
      status: "pending",
      delivery_date: null,
      created_at: createdAt,
    };
    // put() with the same id replaces the whole legacy record.
    await orders.put(migrated);

    await entries.add({
      transcript: old.text ?? "",
      extracted: { customer: old.customer, quantity: old.quantity, amount: old.amount },
      model: null,
      language: "hi-IN",
      created_at: createdAt,
    });
  }
}

export const db = new HisaabDatabase();

// ---------------------------------------------------------------------------
// Customers / products — find-or-create by name (simple case-insensitive match).
// ---------------------------------------------------------------------------

async function findOrCreateCustomer(name: string): Promise<number> {
  const clean = name.trim() || "Customer";
  const existing = await db.customers.toArray();
  const match = existing.find((c) => c.name.toLowerCase() === clean.toLowerCase());
  if (match?.id != null) return match.id;
  return db.customers.add({ name: clean, phone: null, created_at: Date.now() });
}

// ---------------------------------------------------------------------------
// Save from the Home text box — still the basic parse for now (no AI).
// The parsed amount is treated as the whole-order total; money.orderAmounts
// resolves the unit price. We also log the raw text as an entry.
// ---------------------------------------------------------------------------

export async function saveParsedOrder(
  parsed: ParsedOrder,
  text: string,
  language: string,
): Promise<number> {
  return db.transaction("rw", db.customers, db.orders, db.entries, async () => {
    const customerId = await findOrCreateCustomer(parsed.customer || "Customer");
    const quantity = parsed.quantity && parsed.quantity > 0 ? parsed.quantity : 1;
    const resolved = orderAmounts(quantity, null, parsed.amount, 0);
    const createdAt = Date.now();

    const orderId = await db.orders.add({
      customer_id: customerId,
      product_id: null,
      quantity,
      unit_price: resolved.unitPrice ?? 0,
      customizations: null,
      status: "pending",
      delivery_date: null,
      created_at: createdAt,
    });

    await db.entries.add({
      transcript: text,
      extracted: { ...parsed },
      model: null,
      language,
      created_at: createdAt,
    });

    return orderId;
  });
}

// ---------------------------------------------------------------------------
// Payments — record money received from a customer. The amount is spread over
// their orders oldest first (money.allocatePayment decides the split), and one
// payment row is written per order touched. Read and writes share one Dexie
// transaction so they are atomic. The split is pure; this only does storage.
// ---------------------------------------------------------------------------

/**
 * Record a received payment for a customer. Throws (and writes nothing) if the
 * amount is more than the customer owes.
 */
export async function recordReceivedPayment(
  customerId: number,
  amount: number,
  mode: string,
): Promise<void> {
  await db.transaction("rw", db.orders, db.payments, async () => {
    const orders = await db.orders.where("customer_id").equals(customerId).toArray();
    const paidByOrder = await paidInByOrder(orders.map((o) => o.id!));

    const payable: PayableOrder[] = orders.map((o) => ({
      id: o.id!,
      quantity: o.quantity,
      unitPrice: o.unit_price,
      status: o.status,
      createdAt: o.created_at,
      paid: paidByOrder.get(o.id!) || 0,
    }));

    const plan = allocatePayment(payable, amount);
    if (plan.leftover > 0) {
      throw new Error("Payment is more than the balance owed.");
    }

    const createdAt = Date.now();
    for (const part of plan.allocations) {
      await db.payments.add({
        order_id: part.orderId,
        direction: "in",
        amount: part.amount,
        mode,
        created_at: createdAt,
      });
    }
  });
}

/** Sum of received ("in") payments per order id, for the given order ids. */
async function paidInByOrder(orderIds: number[]): Promise<Map<number, number>> {
  const ids = new Set(orderIds);
  const paid = new Map<number, number>();
  const payments = await db.payments.where("direction").equals("in").toArray();
  for (const p of payments) {
    if (p.order_id != null && ids.has(p.order_id)) {
      paid.set(p.order_id, (paid.get(p.order_id) || 0) + p.amount);
    }
  }
  return paid;
}

/** Mark an order delivered (completed). Returns true if it actually changed. */
export async function markDelivered(orderId: number): Promise<boolean> {
  const updated = await db.orders.update(orderId, { status: "completed" });
  return updated > 0;
}

// ---------------------------------------------------------------------------
// Read helpers used across the screens. Any money maths goes through money.ts.
// ---------------------------------------------------------------------------

export interface OrderRow {
  id: number;
  customerId: number | null;
  customer: string;
  product: string;
  quantity: number;
  chips: { text: string; kind: "add" | "remove" }[];
  deliveryDate: number | null;
  delivered: boolean;
  total: number;
  paid: number;
  balance: number;
  createdAt: number;
}

function customizationChips(c: OrderCustomizations | null): OrderRow["chips"] {
  if (!c) return [];
  const chips: OrderRow["chips"] = [];
  for (const item of c.add ?? []) chips.push({ text: item, kind: "add" });
  for (const item of c.remove ?? []) chips.push({ text: item, kind: "remove" });
  return chips;
}

/** One row per live order (cancelled dropped), newest first. */
export async function orderRows(): Promise<OrderRow[]> {
  const [orders, customers, products, inPayments] = await Promise.all([
    db.orders.orderBy("created_at").toArray(),
    db.customers.toArray(),
    db.products.toArray(),
    db.payments.where("direction").equals("in").toArray(),
  ]);

  const customerById = new Map(customers.map((c) => [c.id!, c]));
  const productById = new Map(products.map((p) => [p.id!, p]));
  const paidByOrder = new Map<number, number>();
  for (const pay of inPayments) {
    if (pay.order_id != null) {
      paidByOrder.set(pay.order_id, (paidByOrder.get(pay.order_id) || 0) + pay.amount);
    }
  }

  const rows: OrderRow[] = [];
  for (const order of orders) {
    if (order.status === "cancelled") continue;
    const total = orderValue(order.quantity, order.unit_price);
    const paid = paidByOrder.get(order.id!) || 0;
    rows.push({
      id: order.id!,
      customerId: order.customer_id,
      customer: customerById.get(order.customer_id ?? -1)?.name ?? "Customer",
      product: productById.get(order.product_id ?? -1)?.name ?? "Item",
      quantity: order.quantity,
      chips: customizationChips(order.customizations),
      deliveryDate: order.delivery_date,
      delivered: order.status === "completed",
      total,
      paid,
      balance: total - paid,
      createdAt: order.created_at,
    });
  }
  // Newest-made first reads better on the lists.
  return rows.reverse();
}
