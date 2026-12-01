// The activity log: the shape of each stored change, the field diff used for
// edits, and the short English summaries the History screen shows. Pure: no
// Dexie, no DOM. Writing the rows is ledger.ts's job (commitChange).

import { rupees, rupeesWithPaise } from "./format";
import { formatDateTime } from "./dates";

export type RecordType = "order" | "payment" | "purchase" | "recipe" | "product" | "expense" | "ingredient";
export type ChangeAction = "created" | "edited" | "deleted";

export const RECORD_TYPES: RecordType[] = ["order", "payment", "purchase", "recipe", "product", "expense", "ingredient"];

/** A full record, or the changed fields of one. Anything with plain fields. */
export type Snapshot = object;

/** One change, as the ledger describes it before it is stored. */
export interface ChangeDetail {
  recordType: RecordType;
  recordId: number;
  action: ChangeAction;
  before: Snapshot | null;
  after: Snapshot | null;
}

/** One stored row of the activity table. before and after are JSON text. */
export interface ActivityRow {
  id?: number;
  created_at: number; // epoch milliseconds
  record_type: RecordType;
  record_id: number;
  action: ChangeAction;
  before: string | null;
  after: string | null;
}

/** Turn a change into the row that is stored. */
export function toActivityRow(change: ChangeDetail, createdAt: number): ActivityRow {
  return {
    created_at: createdAt,
    record_type: change.recordType,
    record_id: change.recordId,
    action: change.action,
    before: change.before === null ? null : JSON.stringify(change.before),
    after: change.after === null ? null : JSON.stringify(change.after),
  };
}

/**
 * The fields that differ between two versions of a record, with their before and
 * after values. The id is never a change. Returns null when nothing differs.
 */
export function changedFields(before: Snapshot, after: Snapshot): { before: Snapshot; after: Snapshot } | null {
  const oldValues = before as Record<string, unknown>;
  const newValues = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(oldValues), ...Object.keys(newValues)]);

  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === "id") continue;
    if (sameValue(oldValues[key], newValues[key])) continue;
    changedBefore[key] = oldValues[key] ?? null;
    changedAfter[key] = newValues[key] ?? null;
  }

  if (Object.keys(changedAfter).length === 0) return null;
  return { before: changedBefore, after: changedAfter };
}

// Equal when their JSON is equal. Missing and null count as the same.
function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Parse a stored before/after value; null when there was none. */
export function parseSnapshot(json: string | null): Record<string, unknown> | null {
  return json === null ? null : (JSON.parse(json) as Record<string, unknown>);
}

export const RECORD_LABELS: Record<RecordType, string> = {
  order: "Order",
  payment: "Payment",
  purchase: "Purchase",
  recipe: "Recipe line",
  product: "Hamper type",
  expense: "Expense",
  ingredient: "Ingredient",
};

const FIELD_LABELS: Record<string, string> = {
  quantity: "quantity",
  unit_price: "price per hamper",
  status: "status",
  delivery_date: "delivery date",
  customizations: "add-ons",
  amount: "amount",
  mode: "mode",
  balance: "balance due",
  name: "name",
  price: "selling price",
  unit: "unit",
  counted_in: "counted in",
  pieces_per_kg: "pieces per kg",
  latest_unit_cost: "cost per unit",
};

const RUPEE_FIELDS = new Set(["unit_price", "amount", "balance", "price"]);

function formatValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (field === "latest_unit_cost" && typeof value === "number") return rupeesWithPaise(value);
  if (RUPEE_FIELDS.has(field) && typeof value === "number") return rupees(value);
  if (field === "status") return value === "completed" ? "delivered" : String(value);
  if (field === "delivery_date" && typeof value === "number") return formatDateTime(value);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// The main facts of a record, for "Added ..." and "Deleted ..." lines.
function facts(type: RecordType, record: Record<string, unknown> | null): string {
  if (!record) return "";
  switch (type) {
    case "order":
      return `: ${record.quantity} at ${formatValue("unit_price", record.unit_price)} each`;
    case "payment":
      return `: ${formatValue("amount", record.amount)} by ${record.mode}`;
    case "purchase":
      return `: ${record.item}, ${record.quantity} ${record.unit}, ${formatValue("amount", record.amount)}`;
    case "recipe":
      return `: ${record.quantity} ${record.unit}`;
    case "product":
      return `: ${record.name} at ${formatValue("price", record.price)}`;
    case "ingredient":
      return `: ${record.name}`;
    case "expense":
      return `: ${formatValue("amount", record.amount)} for ${record.category}`;
  }
}

/** A short English sentence describing one activity row. */
export function describeActivity(row: ActivityRow): string {
  const label = RECORD_LABELS[row.record_type];
  const before = parseSnapshot(row.before);
  const after = parseSnapshot(row.after);

  if (row.action === "created") {
    return `Added ${label.toLowerCase()} #${row.record_id}${facts(row.record_type, after)}`;
  }
  if (row.action === "deleted") {
    return `Deleted ${label.toLowerCase()} #${row.record_id}${facts(row.record_type, before)}`;
  }

  const changes = Object.keys(after ?? {}).map((field) => {
    const name = FIELD_LABELS[field] ?? field.replace(/_/g, " ");
    return `${name} from ${formatValue(field, before?.[field])} to ${formatValue(field, after?.[field])}`;
  });
  return `Changed ${changes.join("; ")}`;
}
