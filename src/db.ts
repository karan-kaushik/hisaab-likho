import Dexie, { type Table, type Transaction } from "dexie";
import { orderAmounts, orderValue, type CountUnit, type PurchaseUnit } from "./money";
import type { ActivityRow } from "./activity";

// Local browser database (IndexedDB via Dexie). The tables mirror the Python
// SQLModel models on the `hackathon` branch (app/models.py) — same field names
// and meanings — so the ported money maths behaves the same. Timestamps are
// stored as epoch milliseconds (numbers) rather than Python datetimes.

// Bump this when the table shapes change; Dexie runs the matching .upgrade().
export const SCHEMA_VERSION = 6;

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
  unit: PurchaseUnit | null; // unit of the latest purchase (kilograms or pieces); null until one is saved
  counted_in: CountUnit | null; // grams or pieces, set by how it is packed; null until known
  pieces_per_kg: number | null; // factor, for kilograms packed as pieces only
  category: string; // dry_fruits | chocolates | baked | packaging | other
  latest_unit_cost: number; // cost of one counting unit (gram or piece), from the latest purchase
  created_at: number;
}

export interface Recipe {
  id?: number;
  product_id: number;
  ingredient_id: number;
  quantity: number; // per hamper, in the ingredient's counting unit
  unit: CountUnit;
}

export interface Purchase {
  id?: number;
  item: string;
  quantity: number;
  unit: string | null; // kilograms or pieces (legacy rows may hold other text)
  ingredient_id: number | null;
  amount: number; // total spent on this purchase
  created_at: number;
}

export type ExpenseCategory = "labor" | "delivery" | "other";

export interface Expense {
  id?: number;
  amount: number;
  category: ExpenseCategory;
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
  activity!: Table<ActivityRow, number>;

  constructor() {
    super("hisaab-likho");

    // v1 — the original spike: a single, flat orders table.
    this.version(1).stores({
      orders: "++id, createdAt",
    });

    // v2 — the full model. Redefine orders and add the other eight tables.
    this.version(2).stores(STORES_V2).upgrade(migrateV1ToV2);

    // v3 — ingredients gain a pieces-per-kilogram factor and a per-piece cost.
    // No index changes, so the stores are the same as v2.
    this.version(3).stores(STORES_V2).upgrade(migrateV2ToV3);

    // v4 — ingredients say whether they are counted in grams or pieces; recipe
    // lines carry their unit. No index changes.
    this.version(4).stores(STORES_V2).upgrade(migrateV3ToV4);

    // v5 — no change to the table shapes. Kept so databases already on v5 still open.
    this.version(5).stores(STORES_V2);

    // v6 — the activity log: one row per created, edited or deleted record.
    // No upgrade step; the table starts empty.
    this.version(SCHEMA_VERSION).stores(STORES_V6);
  }
}

// The v2 table layout, shared by v2 and v3 (v3 changes fields, not indexes).
const STORES_V2 = {
  customers: "++id, name, created_at",
  products: "++id, name, created_at",
  orders: "++id, customer_id, product_id, status, delivery_date, created_at",
  payments: "++id, order_id, direction, created_at",
  ingredients: "++id, name, category, created_at",
  recipes: "++id, product_id, ingredient_id, [product_id+ingredient_id]",
  purchases: "++id, ingredient_id, created_at",
  expenses: "++id, category, created_at",
  entries: "++id, created_at",
};

// The v6 layout: the v2 tables plus the activity log.
const STORES_V6 = {
  ...STORES_V2,
  activity: "++id, created_at, record_type",
};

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

// v2 -> v3. Ingredient costs are now per piece. Piece ingredients keep their old
// cost (it was already per piece). Kilogram ingredients start with no factor and
// no cost until one is given. Gram purchases become kilograms (grams / 1000).
// Recipe lines entered in grams or kilograms cannot be turned into pieces here,
// so they are left as they are.
async function migrateV2ToV3(tx: Transaction): Promise<void> {
  interface LegacyIngredient {
    id?: number;
    name: string;
    unit: string;
    category: string;
    latest_unit_cost?: number;
    created_at: number;
  }
  interface LegacyPurchase {
    id?: number;
    item: string;
    quantity: number;
    unit: string | null;
    ingredient_id: number | null;
    amount: number;
    created_at: number;
  }

  // The v3 shape, as this step leaves it (v4 renames and adds fields after it).
  interface V3Ingredient {
    id?: number;
    name: string;
    unit: PurchaseUnit | null;
    pieces_per_kg: number | null;
    category: string;
    latest_piece_cost: number;
    created_at: number;
  }

  const ingredients = tx.table("ingredients");
  const legacyIngredients = (await ingredients.toArray()) as LegacyIngredient[];
  for (const old of legacyIngredients) {
    const isPieces = old.unit === "pieces";
    const migrated: V3Ingredient = {
      id: old.id,
      name: old.name,
      unit: isPieces ? "pieces" : "kilograms",
      pieces_per_kg: null,
      category: old.category,
      latest_piece_cost: isPieces ? (old.latest_unit_cost ?? 0) : 0,
      created_at: old.created_at,
    };
    await ingredients.put(migrated);
  }

  const purchases = tx.table("purchases");
  const legacyPurchases = (await purchases.toArray()) as LegacyPurchase[];
  for (const old of legacyPurchases) {
    if (old.unit === "grams") {
      await purchases.put({ ...old, quantity: old.quantity / 1000, unit: "kilograms" });
    }
  }
}

// v3 -> v4. An ingredient is counted in pieces if it is bought in pieces or has
// a factor; otherwise it is not known yet and its next kilogram purchase asks how
// it is packed. The per-piece cost becomes a cost per counting unit. Recipe lines
// get a unit: kilogram lines become grams (x1000), gram lines stay grams, and
// lines saved before units existed are pieces. An ingredient with no counting
// unit takes its first recipe's unit. A recipe whose unit disagrees with its
// ingredient is kept as it is.
async function migrateV3ToV4(tx: Transaction): Promise<void> {
  interface V3Ingredient {
    id?: number;
    name: string;
    unit: PurchaseUnit | null;
    pieces_per_kg: number | null;
    category: string;
    latest_piece_cost: number;
    created_at: number;
  }
  interface LegacyRecipe {
    id?: number;
    product_id: number;
    ingredient_id: number;
    quantity: number;
    unit?: string;
  }

  const ingredients = tx.table("ingredients");
  const counted = new Map<number, CountUnit | null>();
  for (const old of (await ingredients.toArray()) as V3Ingredient[]) {
    const countedIn: CountUnit | null = old.unit === "pieces" || old.pieces_per_kg != null ? "pieces" : null;
    counted.set(old.id!, countedIn);
    const migrated: Ingredient = {
      id: old.id,
      name: old.name,
      unit: old.unit,
      counted_in: countedIn,
      pieces_per_kg: old.pieces_per_kg,
      category: old.category,
      latest_unit_cost: old.latest_piece_cost,
      created_at: old.created_at,
    };
    await ingredients.put(migrated);
  }

  const recipes = tx.table("recipes");
  for (const old of (await recipes.toArray()) as LegacyRecipe[]) {
    let quantity = old.quantity;
    let unit: CountUnit = "pieces";
    if (old.unit === "kilograms") {
      quantity = old.quantity * 1000;
      unit = "grams";
    } else if (old.unit === "grams") {
      unit = "grams";
    }
    await recipes.put({ ...old, quantity, unit });

    if (counted.get(old.ingredient_id) == null) {
      counted.set(old.ingredient_id, unit);
      await ingredients.update(old.ingredient_id, { counted_in: unit });
    }
  }
}

export const db = new HisaabDatabase();

// ---------------------------------------------------------------------------
// The store every write goes through (see ledger.ts). The tables are the
// database's own tables; the transaction covers all of them, so a change and
// its activity row commit or roll back together.
// ---------------------------------------------------------------------------

/** The tables a write can touch. Dexie's own tables satisfy this. */
export interface LedgerTables {
  customers: Table<Customer, number>;
  products: Table<Product, number>;
  orders: Table<Order, number>;
  payments: Table<Payment, number>;
  ingredients: Table<Ingredient, number>;
  recipes: Table<Recipe, number>;
  purchases: Table<Purchase, number>;
  expenses: Table<Expense, number>;
  entries: Table<Entry, number>;
  activity: Table<ActivityRow, number>;
}

/** Runs `work` as one all-or-nothing transaction over every table. */
export interface LedgerStore {
  tables: LedgerTables;
  transaction<T>(work: () => Promise<T>): Promise<T>;
}

/** The store the app uses: the real Dexie database. */
export const dexieStore: LedgerStore = {
  tables: db,
  transaction: async (work) => db.transaction("rw", db.tables, work),
};

// ---------------------------------------------------------------------------
// Read helpers used across the screens. Any money maths goes through money.ts.
// ---------------------------------------------------------------------------

export interface OrderRow {
  id: number;
  customerId: number | null;
  customer: string;
  product: string;
  quantity: number;
  unitPrice: number;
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
      unitPrice: order.unit_price,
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

