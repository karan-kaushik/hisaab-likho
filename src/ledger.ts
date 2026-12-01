// The one place the app writes. Every save, edit and delete runs through
// commitChange, which writes the change and its activity rows in ONE transaction:
// if a log row cannot be written, the change rolls back with it. Money maths
// comes from money.ts; this file reads rows, decides what changed, and writes.

import type {
  Customer,
  Expense,
  ExpenseCategory,
  Ingredient,
  LedgerStore,
  LedgerTables,
  Order,
  Payment,
  Product,
  Purchase,
  Recipe,
} from "./db";
import type { Draft } from "./intent";
import { changedFields, toActivityRow, type ChangeDetail, type RecordType, type Snapshot } from "./activity";
import {
  allocatePayment,
  amountPaid,
  balance,
  costPerCountedUnit,
  countedQuantity,
  orderAmounts,
  orderValue,
  type CountUnit,
  type PayableOrder,
  type PurchaseUnit,
} from "./money";
import { rupees } from "./format";
import type { ParsedOrder } from "./parse";

/** Shown when an order with payments is asked to be deleted. */
export const ORDER_HAS_PAYMENTS = "This order has payments. Delete those payments first.";

/** What a write returns, and the changes it made (each one is logged). */
interface Written<T> {
  value: T;
  changes: ChangeDetail[];
}

/**
 * Run `write` and store its activity rows in one transaction. The rows are
 * written after the change, inside the same transaction, so a failed log write
 * rolls the change back too. Nothing else in the app writes to the activity table.
 */
export async function commitChange<T>(
  store: LedgerStore,
  write: (t: LedgerTables) => Promise<Written<T>>,
): Promise<T> {
  return store.transaction(async () => {
    const { value, changes } = await write(store.tables);
    const createdAt = Date.now();
    for (const change of changes) {
      await store.tables.activity.add(toActivityRow(change, createdAt));
    }
    return value;
  });
}

// ---------------------------------------------------------------------------
// Change helpers. Each returns the change, or null when nothing differs.
// ---------------------------------------------------------------------------

function created(recordType: RecordType, recordId: number, after: Snapshot): ChangeDetail {
  return { recordType, recordId, action: "created", before: null, after };
}

function deleted(recordType: RecordType, recordId: number, before: Snapshot): ChangeDetail {
  return { recordType, recordId, action: "deleted", before, after: null };
}

/** An edit that stores only the fields that differ, or null if none did. */
function edited(recordType: RecordType, recordId: number, before: Snapshot, after: Snapshot): ChangeDetail | null {
  const diff = changedFields(before, after);
  if (!diff) return null;
  return { recordType, recordId, action: "edited", before: diff.before, after: diff.after };
}

/** The order's balance due moved from one value to another (a derived change). */
function orderBalanceChange(orderId: number, before: number, after: number): ChangeDetail | null {
  return edited("order", orderId, { balance: before }, { balance: after });
}

function pushIfChanged(changes: ChangeDetail[], change: ChangeDetail | null): void {
  if (change) changes.push(change);
}

// ---------------------------------------------------------------------------
// Reads used by the writes. Money comes from money.ts.
// ---------------------------------------------------------------------------

/**
 * Money received against one order. A payment can be left out, to work out what
 * the balance would be without it.
 */
async function paidOn(t: LedgerTables, orderId: number, excludedPaymentId: number | null = null): Promise<number> {
  const rows = await t.payments.where("order_id").equals(orderId).toArray();
  return amountPaid(rows.filter((p) => p.direction === "in" && p.id !== excludedPaymentId));
}

/** Balance due on an order: its total (quantity x price) minus what was paid. */
async function balanceOn(t: LedgerTables, order: Order, excludedPaymentId: number | null = null): Promise<number> {
  const total = orderValue(order.quantity, order.unit_price);
  return balance(total, await paidOn(t, order.id!, excludedPaymentId));
}

/** The balance due on an order right now. */
export async function orderBalance(store: LedgerStore, orderId: number): Promise<number> {
  const order = await store.tables.orders.get(orderId);
  if (!order) throw new Error("That order was not found.");
  return balanceOn(store.tables, order);
}

async function findOrCreateCustomer(t: LedgerTables, name: string): Promise<number> {
  const clean = name.trim() || "Customer";
  const existing = await t.customers.toArray();
  const match = existing.find((c: Customer) => c.name.toLowerCase() === clean.toLowerCase());
  if (match?.id != null) return match.id;
  return t.customers.add({ name: clean, phone: null, created_at: Date.now() });
}

// ---------------------------------------------------------------------------
// Orders from the Home text box, and receiving payments.
// ---------------------------------------------------------------------------

/** Save an order from the Home text box (the basic parse, no AI yet). */
export async function saveParsedOrder(
  store: LedgerStore,
  parsed: ParsedOrder,
  text: string,
  language: string,
): Promise<number> {
  return commitChange(store, async (t) => {
    const customerId = await findOrCreateCustomer(t, parsed.customer || "Customer");
    const quantity = parsed.quantity && parsed.quantity > 0 ? parsed.quantity : 1;
    const resolved = orderAmounts(quantity, null, parsed.amount, 0);
    const createdAt = Date.now();

    const record: Order = {
      customer_id: customerId,
      product_id: null,
      quantity,
      unit_price: resolved.unitPrice ?? 0,
      customizations: null,
      status: "pending",
      delivery_date: null,
      created_at: createdAt,
    };
    const orderId = await t.orders.add(record);

    await t.entries.add({
      transcript: text,
      extracted: { ...parsed },
      model: null,
      language,
      created_at: createdAt,
    });

    return { value: orderId, changes: [created("order", orderId, { ...record, id: orderId })] };
  });
}

/** The id of the customer with this name (case-insensitive), or null if there is none. */
export async function findCustomerId(store: LedgerStore, name: string): Promise<number | null> {
  const key = name.trim().toLowerCase();
  const customers = await store.tables.customers.toArray();
  const match = customers.find((c) => c.name.trim().toLowerCase() === key);
  return match?.id ?? null;
}

/** Record an expense (labour, delivery, other). The note keeps the entry text. */
export async function saveExpense(
  store: LedgerStore,
  input: { amount: number; category: ExpenseCategory; mode: string; note: string | null },
): Promise<number> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error("Enter an amount above zero.");
  }
  return commitChange(store, async (t) => {
    const record: Expense = {
      amount: input.amount,
      category: input.category,
      mode: input.mode,
      note: input.note,
      created_at: Date.now(),
    };
    const expenseId = await t.expenses.add(record);
    return { value: expenseId, changes: [created("expense", expenseId, { ...record, id: expenseId })] };
  });
}

/** Answers to the purchase questions, once the user has given them. */
export interface PurchaseAnswers {
  packedIn?: CountUnit | null;
  piecesPerKg?: number | null;
}

/**
 * Save one routed entry through the existing write paths. Each path goes through
 * commitChange, so every saved entry is logged. A payment needs its customer to
 * exist already. A purchase may throw PurchaseQuestionError, and nothing is saved then.
 */
export async function saveDraft(
  store: LedgerStore,
  draft: Draft,
  text: string,
  language: string,
  answers: PurchaseAnswers = {},
): Promise<void> {
  switch (draft.type) {
    case "order":
      await saveParsedOrder(store, draft.parsed, text, language);
      return;
    case "payment": {
      if (draft.amount === null) throw new Error("Enter the amount.");
      const customerId = await findCustomerId(store, draft.customer);
      if (customerId === null) {
        throw new Error(`No customer named ${draft.customer} yet. Save an order for them first.`);
      }
      await recordReceivedPayment(store, customerId, draft.amount, draft.mode);
      return;
    }
    case "purchase": {
      if (draft.quantity === null || draft.unit === null || draft.amount === null) {
        throw new Error("Add the quantity, unit and cost.");
      }
      await savePurchase(store, {
        item: draft.item,
        quantity: draft.quantity,
        unit: draft.unit,
        amount: draft.amount,
        packedIn: answers.packedIn ?? null,
        piecesPerKg: answers.piecesPerKg ?? null,
      });
      return;
    }
    case "expense":
      if (draft.amount === null) throw new Error("Enter the amount.");
      await saveExpense(store, { amount: draft.amount, category: draft.category, mode: "cash", note: text });
      return;
  }
}

/** Mark an order delivered (completed). Returns true if it actually changed. */
export async function markDelivered(store: LedgerStore, orderId: number): Promise<boolean> {
  return commitChange(store, async (t) => {
    const order = await t.orders.get(orderId);
    if (!order) return { value: false, changes: [] };

    const change = edited("order", orderId, order, { ...order, status: "completed" });
    if (!change) return { value: false, changes: [] };

    await t.orders.update(orderId, { status: "completed" });
    return { value: true, changes: [change] };
  });
}

/**
 * Record a received payment for a customer. The amount is spread over their
 * orders oldest first. Each payment row is logged, and so is each order balance
 * it moves. Throws (and writes nothing) if the amount is more than the customer owes.
 */
export async function recordReceivedPayment(
  store: LedgerStore,
  customerId: number,
  amount: number,
  mode: string,
): Promise<void> {
  await commitChange(store, async (t) => {
    const orders = await t.orders.where("customer_id").equals(customerId).toArray();
    const ordersById = new Map(orders.map((o) => [o.id!, o]));

    const payable: PayableOrder[] = [];
    for (const o of orders) {
      payable.push({
        id: o.id!,
        quantity: o.quantity,
        unitPrice: o.unit_price,
        status: o.status,
        createdAt: o.created_at,
        paid: await paidOn(t, o.id!),
      });
    }

    const plan = allocatePayment(payable, amount);
    if (plan.leftover > 0) {
      throw new Error("Payment is more than the balance owed.");
    }

    const createdAt = Date.now();
    const changes: ChangeDetail[] = [];
    for (const part of plan.allocations) {
      const order = ordersById.get(part.orderId)!;
      const before = await balanceOn(t, order);

      const record: Payment = {
        order_id: part.orderId,
        direction: "in",
        amount: part.amount,
        mode,
        created_at: createdAt,
      };
      const paymentId = await t.payments.add(record);
      changes.push(created("payment", paymentId, { ...record, id: paymentId }));

      const after = await balanceOn(t, order);
      pushIfChanged(changes, orderBalanceChange(part.orderId, before, after));
    }
    return { value: undefined, changes };
  });
}

// ---------------------------------------------------------------------------
// Editing and deleting orders.
// ---------------------------------------------------------------------------

export interface OrderEdit {
  quantity: number;
  unitPrice: number;
}

/**
 * Change an order's quantity or price per hamper. The total and balance follow
 * from money.ts. The new total cannot be less than what is already paid.
 */
export async function editOrder(store: LedgerStore, orderId: number, edit: OrderEdit): Promise<void> {
  if (!Number.isInteger(edit.quantity) || edit.quantity <= 0) {
    throw new Error("Enter a whole number of hampers above zero.");
  }
  if (!Number.isFinite(edit.unitPrice) || edit.unitPrice <= 0) {
    throw new Error("Enter a price per hamper above zero.");
  }

  await commitChange(store, async (t) => {
    const order = await t.orders.get(orderId);
    if (!order) throw new Error("That order was not found.");

    const updated = { quantity: edit.quantity, unit_price: edit.unitPrice };
    const paid = await paidOn(t, orderId);
    const owed = balance(orderValue(updated.quantity, updated.unit_price), paid);
    if (owed < 0) {
      throw new Error(`The new total is less than the ${rupees(paid)} already paid.`);
    }

    await t.orders.update(orderId, updated);
    const changes: ChangeDetail[] = [];
    pushIfChanged(changes, edited("order", orderId, order, { ...order, ...updated }));
    return { value: undefined, changes };
  });
}

/** Delete an order. Blocked while any payment is attached to it. */
export async function deleteOrder(store: LedgerStore, orderId: number): Promise<void> {
  await commitChange(store, async (t) => {
    const order = await t.orders.get(orderId);
    if (!order) throw new Error("That order was not found.");

    const payments = await t.payments.where("order_id").equals(orderId).toArray();
    if (payments.length > 0) throw new Error(ORDER_HAS_PAYMENTS);

    await t.orders.delete(orderId);
    return { value: undefined, changes: [deleted("order", orderId, order)] };
  });
}

// ---------------------------------------------------------------------------
// Editing and deleting payments. Each one moves the order balance, and that
// move is logged as well.
// ---------------------------------------------------------------------------

export interface PaymentEdit {
  amount: number;
  mode: string;
}

/** Change a payment's amount or mode. The order balance follows from money.ts. */
export async function editPayment(store: LedgerStore, paymentId: number, edit: PaymentEdit): Promise<void> {
  if (!Number.isFinite(edit.amount) || edit.amount <= 0) {
    throw new Error("Enter an amount above zero.");
  }
  if (!edit.mode) throw new Error("Choose how the money was received.");

  await commitChange(store, async (t) => {
    const payment = await t.payments.get(paymentId);
    if (!payment) throw new Error("That payment was not found.");

    const order = payment.order_id != null ? await t.orders.get(payment.order_id) : undefined;
    const balanceBefore = order ? await balanceOn(t, order) : null;

    const updated = { amount: edit.amount, mode: edit.mode };
    await t.payments.update(paymentId, updated);

    const changes: ChangeDetail[] = [];
    pushIfChanged(changes, edited("payment", paymentId, payment, { ...payment, ...updated }));

    if (order && balanceBefore !== null) {
      const balanceAfter = await balanceOn(t, order);
      if (balanceAfter < 0) throw new Error("Amount is more than the balance owed on this order.");
      pushIfChanged(changes, orderBalanceChange(order.id!, balanceBefore, balanceAfter));
    }
    return { value: undefined, changes };
  });
}

/**
 * Delete a payment. Its effect on the order it was applied to is reversed in the
 * same transaction, and the balance change is logged with the deletion.
 */
export async function deletePayment(store: LedgerStore, paymentId: number): Promise<void> {
  await commitChange(store, async (t) => {
    const payment = await t.payments.get(paymentId);
    if (!payment) throw new Error("That payment was not found.");

    const order = payment.order_id != null ? await t.orders.get(payment.order_id) : undefined;
    // The balance with this payment excluded is the balance after the delete.
    const balanceAfter = order ? await balanceOn(t, order, paymentId) : null;
    const balanceBefore = order ? await balanceOn(t, order) : null;

    await t.payments.delete(paymentId);

    const changes: ChangeDetail[] = [deleted("payment", paymentId, payment)];
    if (order && balanceBefore !== null && balanceAfter !== null) {
      pushIfChanged(changes, orderBalanceChange(order.id!, balanceBefore, balanceAfter));
    }
    return { value: undefined, changes };
  });
}

export interface PaymentDeletePreview {
  payment: Payment;
  balanceBefore: number | null; // null when the payment has no order
  balanceAfter: number | null;
}

/** What deleting a payment would change, for the confirmation message. Reads only. */
export async function previewPaymentDelete(store: LedgerStore, paymentId: number): Promise<PaymentDeletePreview> {
  const payment = await store.tables.payments.get(paymentId);
  if (!payment) throw new Error("That payment was not found.");

  const order = payment.order_id != null ? await store.tables.orders.get(payment.order_id) : undefined;
  if (!order) return { payment, balanceBefore: null, balanceAfter: null };

  return {
    payment,
    balanceBefore: await balanceOn(store.tables, order),
    balanceAfter: await balanceOn(store.tables, order, paymentId),
  };
}

// ---------------------------------------------------------------------------
// Hamper types, recipes and raw materials (Hisaab). Validate here; the cost
// arithmetic lives in money.ts.
// ---------------------------------------------------------------------------

/** Create a hamper type with its selling price. */
export async function addProduct(store: LedgerStore, name: string, price: number): Promise<number> {
  const clean = name.trim();
  if (!clean) throw new Error("Give the hamper a name.");
  if (!Number.isFinite(price) || price <= 0) throw new Error("Enter a selling price above zero.");

  return commitChange(store, async (t) => {
    const record: Product = { name: clean, price, created_at: Date.now() };
    const productId = await t.products.add(record);
    return { value: productId, changes: [created("product", productId, { ...record, id: productId })] };
  });
}

export interface RecipeLineInput {
  name: string;
  quantity: number; // per hamper, in unit
  unit: CountUnit;
}

/**
 * Find an ingredient by name (case-insensitive), or create it if new. A new
 * ingredient is not bought or packed yet; its first purchase or recipe sets that.
 * A created ingredient is added to `changes`.
 */
async function findOrCreateIngredient(t: LedgerTables, name: string, changes: ChangeDetail[]): Promise<Ingredient> {
  const key = name.trim().toLowerCase();
  const all = await t.ingredients.toArray();
  const existing = all.find((ing) => ing.name.trim().toLowerCase() === key);
  if (existing) return existing;

  const record: Ingredient = {
    name: name.trim(),
    unit: null,
    counted_in: null,
    pieces_per_kg: null,
    category: "other",
    latest_unit_cost: 0, // set by the first purchase
    created_at: Date.now(),
  };
  const id = await t.ingredients.add(record);
  const saved = { ...record, id };
  changes.push(created("ingredient", id, saved));
  return saved;
}

/**
 * Replace a hamper's recipe with the given ingredient lines. Lines that are
 * unchanged are kept as they are; removed lines are logged as deleted and new
 * ones as created.
 */
export async function saveRecipe(store: LedgerStore, productId: number, lines: RecipeLineInput[]): Promise<void> {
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

  await commitChange(store, async (t) => {
    const changes: ChangeDetail[] = [];

    const wanted: Recipe[] = [];
    for (const line of lines) {
      const ingredient = await findOrCreateIngredient(t, line.name, changes);
      if (ingredient.counted_in == null) {
        await t.ingredients.update(ingredient.id!, { counted_in: line.unit });
        pushIfChanged(
          changes,
          edited("ingredient", ingredient.id!, ingredient, { ...ingredient, counted_in: line.unit }),
        );
      } else if (ingredient.counted_in !== line.unit) {
        throw new Error(`${ingredient.name} is counted in ${ingredient.counted_in}. Use ${ingredient.counted_in} for it.`);
      }
      wanted.push({
        product_id: productId,
        ingredient_id: ingredient.id!,
        quantity: line.quantity,
        unit: line.unit,
      });
    }

    const lineKey = (r: Recipe) => `${r.ingredient_id}|${r.quantity}|${r.unit}`;
    const current = await t.recipes.where("product_id").equals(productId).toArray();
    const wantedKeys = new Set(wanted.map(lineKey));
    const currentKeys = new Set(current.map(lineKey));

    for (const old of current) {
      if (wantedKeys.has(lineKey(old))) continue;
      await t.recipes.delete(old.id!);
      changes.push(deleted("recipe", old.id!, old));
    }
    for (const record of wanted) {
      if (currentKeys.has(lineKey(record))) continue;
      const id = await t.recipes.add(record);
      changes.push(created("recipe", id, { ...record, id }));
    }

    return { value: undefined, changes };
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
export async function savePurchase(store: LedgerStore, input: PurchaseInput): Promise<void> {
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

  await commitChange(store, async (t) => {
    const changes: ChangeDetail[] = [];
    // The purchase unit is the unit of this purchase; it does not lock the ingredient.
    // How the ingredient is packed (counted_in) is what decides the rest.
    const ingredient = await findOrCreateIngredient(t, item, changes);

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
    const updated = {
      unit: input.unit,
      counted_in: counted,
      pieces_per_kg: factor,
      latest_unit_cost: costPerCountedUnit(input.amount, countedQty),
    };
    await t.ingredients.update(ingredient.id!, updated);
    pushIfChanged(changes, edited("ingredient", ingredient.id!, ingredient, { ...ingredient, ...updated }));

    const record: Purchase = {
      item,
      quantity: input.quantity,
      unit: input.unit,
      ingredient_id: ingredient.id!,
      amount: input.amount,
      created_at: Date.now(),
    };
    const purchaseId = await t.purchases.add(record);
    changes.push(created("purchase", purchaseId, { ...record, id: purchaseId }));

    return { value: undefined, changes };
  });
}

/**
 * Set or change the pieces per kilogram of an ingredient that is bought in
 * kilograms and packed as pieces. The latest cost per piece is worked out again
 * from its latest purchase, so the cost follows the new factor.
 */
export async function setPiecesPerKg(store: LedgerStore, ingredientId: number, piecesPerKg: number): Promise<void> {
  if (!Number.isFinite(piecesPerKg) || piecesPerKg <= 0) {
    throw new Error("Enter how many pieces are in one kilogram, above zero.");
  }

  await commitChange(store, async (t) => {
    const ingredient = await t.ingredients.get(ingredientId);
    if (!ingredient) throw new Error("That ingredient was not found.");
    if (ingredient.counted_in !== "pieces") {
      throw new Error(`${ingredient.name} is not packed as pieces, so it has no factor.`);
    }

    const purchases = (await t.purchases.where("ingredient_id").equals(ingredientId).toArray()).sort(
      (a, b) => a.created_at - b.created_at,
    );
    const latest = purchases[purchases.length - 1];
    let latestUnitCost = ingredient.latest_unit_cost;
    if (latest && latest.unit === "kilograms") {
      const pieces = countedQuantity(latest.quantity, latest.unit, "pieces", piecesPerKg);
      latestUnitCost = costPerCountedUnit(latest.amount, pieces);
    }

    const updated = { pieces_per_kg: piecesPerKg, latest_unit_cost: latestUnitCost };
    await t.ingredients.update(ingredientId, updated);

    const changes: ChangeDetail[] = [];
    pushIfChanged(changes, edited("ingredient", ingredientId, ingredient, { ...ingredient, ...updated }));
    return { value: undefined, changes };
  });
}
