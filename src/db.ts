import Dexie, { type Table, type Transaction } from "dexie";
import {
  allocatePayment,
  costPerCountedUnit,
  countedQuantity,
  isPurchaseUnit,
  orderAmounts,
  orderValue,
  type CountUnit,
  type PayableOrder,
  type PurchaseUnit,
} from "./money";
import type { ParsedOrder } from "./parse";

// Local browser database (IndexedDB via Dexie). The tables mirror the Python
// SQLModel models on the `hackathon` branch (app/models.py) — same field names
// and meanings — so the ported money maths behaves the same. Timestamps are
// stored as epoch milliseconds (numbers) rather than Python datetimes.

// Bump this when the table shapes change; Dexie runs the matching .upgrade().
export const SCHEMA_VERSION = 5;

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
  box_cost?: number; // fixed cost of this hamper's box, per hamper; missing means 0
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
    this.version(2).stores(STORES_V2).upgrade(migrateV1ToV2);

    // v3 — ingredients gain a pieces-per-kilogram factor and a per-piece cost.
    // No index changes, so the stores are the same as v2.
    this.version(3).stores(STORES_V2).upgrade(migrateV2ToV3);

    // v4 — ingredients say whether they are counted in grams or pieces; recipe
    // lines carry their unit. No index changes.
    this.version(4).stores(STORES_V2).upgrade(migrateV3ToV4);

    // v5 — hamper types gain a box cost. Existing rows simply have none (0).
    this.version(SCHEMA_VERSION).stores(STORES_V2);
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

// ---------------------------------------------------------------------------
// Products, recipes and purchases (Hisaab). These validate and store only; the
// cost arithmetic lives in money.ts.
// ---------------------------------------------------------------------------

/** Create a hamper type with its selling price. */
export async function addProduct(name: string, price: number): Promise<number> {
  const clean = name.trim();
  if (!clean) throw new Error("Give the hamper a name.");
  if (!Number.isFinite(price) || price <= 0) throw new Error("Enter a selling price above zero.");
  return db.products.add({ name: clean, price, created_at: Date.now() });
}

/** Set the fixed box cost of a hamper, per hamper. Zero is allowed. */
export async function setBoxCost(productId: number, boxCost: number): Promise<void> {
  if (!Number.isFinite(boxCost) || boxCost < 0) {
    throw new Error("Enter the box cost as zero or more.");
  }
  const updated = await db.products.update(productId, { box_cost: boxCost });
  if (updated === 0) throw new Error("That hamper was not found.");
}

export interface RecipeLineInput {
  name: string;
  quantity: number; // per hamper, in unit
  unit: CountUnit;
}

/**
 * Find an ingredient by name (case-insensitive), or create it if new. A new
 * ingredient is not bought or packed yet; its first purchase or recipe sets that.
 */
async function findOrCreateIngredient(name: string): Promise<Ingredient> {
  const key = name.trim().toLowerCase();
  const all = await db.ingredients.toArray();
  const existing = all.find((ing) => ing.name.trim().toLowerCase() === key);
  if (existing) return existing;

  const created: Ingredient = {
    name: name.trim(),
    unit: null,
    counted_in: null,
    pieces_per_kg: null,
    category: "other",
    latest_unit_cost: 0, // set by the first purchase
    created_at: Date.now(),
  };
  created.id = await db.ingredients.add(created);
  return created;
}

/** Replace a hamper's recipe with the given ingredient lines. */
export async function saveRecipe(productId: number, lines: RecipeLineInput[]): Promise<void> {
  const seen = new Set<string>();
  for (const line of lines) {
    const label = line.name.trim();
    const key = label.toLowerCase();
    if (!key) throw new Error("Every ingredient needs a name.");
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
      throw new Error(`Enter a quantity above zero for ${label}.`);
    }
    if (seen.has(key)) throw new Error(`${label} is listed twice.`);
    seen.add(key);
  }

  await db.transaction("rw", db.ingredients, db.recipes, async () => {
    const rows: Recipe[] = [];
    for (const line of lines) {
      const ingredient = await findOrCreateIngredient(line.name);
      if (ingredient.counted_in == null) {
        await db.ingredients.update(ingredient.id!, { counted_in: line.unit });
      } else if (ingredient.counted_in !== line.unit) {
        throw new Error(`${ingredient.name} is counted in ${ingredient.counted_in}. Use ${ingredient.counted_in} for it.`);
      }
      rows.push({
        product_id: productId,
        ingredient_id: ingredient.id!,
        quantity: line.quantity,
        unit: line.unit,
      });
    }
    await db.recipes.where("product_id").equals(productId).delete();
    await db.recipes.bulkAdd(rows);
  });
}

/** The question a purchase needs answered before it can be saved. */
export type PurchaseQuestion = "packed_in" | "pieces_per_kg";

/**
 * Thrown when a purchase needs an answer first. Nothing is saved, so the caller
 * can ask the question and save again. "packed_in": is a kilogram bought for the
 * first time packed in grams or in pieces? "pieces_per_kg": how many pieces are
 * in one kilogram of a kilogram packed as pieces?
 */
export class PurchaseQuestionError extends Error {
  readonly question: PurchaseQuestion;

  constructor(question: PurchaseQuestion) {
    super(question === "packed_in" ? "How is it packed?" : "How many pieces in one kilogram?");
    this.name = "PurchaseQuestionError";
    this.question = question;
  }
}

export interface PurchaseInput {
  item: string;
  quantity: number;
  unit: PurchaseUnit;
  amount: number; // total paid for this purchase
  packedIn?: CountUnit | null; // answer to "How is it packed?", if it was asked
  piecesPerKg?: number | null; // answer to "How many pieces in one kilogram?", if it was asked
}

/**
 * Record a raw-material purchase. The item is matched to an ingredient (created
 * if new). Pieces are counted in pieces. A kilogram is counted in grams or pieces
 * as the ingredient is packed, and a kilogram packed as pieces needs its factor.
 * Missing answers throw PurchaseQuestionError and nothing is written.
 */
export async function savePurchase(input: PurchaseInput): Promise<void> {
  const item = input.item.trim();
  if (!item) throw new Error("Name the item you bought.");
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new Error("Enter a quantity above zero.");
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error("Enter the amount paid, above zero.");
  }
  const givenFactor = input.piecesPerKg ?? null;
  if (givenFactor !== null && (!Number.isFinite(givenFactor) || givenFactor <= 0)) {
    throw new Error("Enter how many pieces are in one kilogram, above zero.");
  }

  await db.transaction("rw", db.ingredients, db.purchases, async () => {
    // The purchase unit is the unit of this purchase; it does not lock the ingredient.
    // How the ingredient is packed (counted_in) is what decides the rest.
    const ingredient = await findOrCreateIngredient(item);

    let counted: CountUnit;
    if (input.unit === "pieces") {
      counted = "pieces";
    } else if (ingredient.counted_in != null) {
      counted = ingredient.counted_in;
    } else {
      if (input.packedIn == null) throw new PurchaseQuestionError("packed_in");
      counted = input.packedIn;
    }
    if (ingredient.counted_in != null && ingredient.counted_in !== counted) {
      throw new Error(`${ingredient.name} is packed in ${ingredient.counted_in}, so it cannot be bought in ${input.unit}.`);
    }

    const factor =
      input.unit === "kilograms" && counted === "pieces" ? (ingredient.pieces_per_kg ?? givenFactor) : null;
    if (input.unit === "kilograms" && counted === "pieces" && factor == null) {
      throw new PurchaseQuestionError("pieces_per_kg");
    }

    const countedQty = countedQuantity(input.quantity, input.unit, counted, factor);
    await db.ingredients.update(ingredient.id!, {
      unit: input.unit,
      counted_in: counted,
      pieces_per_kg: factor,
      latest_unit_cost: costPerCountedUnit(input.amount, countedQty),
    });
    await db.purchases.add({
      item,
      quantity: input.quantity,
      unit: input.unit,
      ingredient_id: ingredient.id!,
      amount: input.amount,
      created_at: Date.now(),
    });
  });
}

/**
 * Set or change the pieces per kilogram of an ingredient that is bought in
 * kilograms and packed as pieces. The latest cost per piece is worked out again
 * from its latest purchase, so the cost follows the new factor.
 */
export async function setPiecesPerKg(ingredientId: number, piecesPerKg: number): Promise<void> {
  if (!Number.isFinite(piecesPerKg) || piecesPerKg <= 0) {
    throw new Error("Enter how many pieces are in one kilogram, above zero.");
  }

  await db.transaction("rw", db.ingredients, db.purchases, async () => {
    const ingredient = await db.ingredients.get(ingredientId);
    if (!ingredient) throw new Error("That ingredient was not found.");
    if (ingredient.counted_in !== "pieces") {
      throw new Error(`${ingredient.name} is not packed as pieces, so it has no factor.`);
    }

    const purchases = await db.purchases.where("ingredient_id").equals(ingredientId).sortBy("created_at");
    const latest = purchases[purchases.length - 1];
    let latestUnitCost = ingredient.latest_unit_cost;
    if (latest && latest.unit === "kilograms") {
      const pieces = countedQuantity(latest.quantity, latest.unit, "pieces", piecesPerKg);
      latestUnitCost = costPerCountedUnit(latest.amount, pieces);
    }

    await db.ingredients.update(ingredientId, {
      pieces_per_kg: piecesPerKg,
      latest_unit_cost: latestUnitCost,
    });
  });
}
