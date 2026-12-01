import { describe, it, expect } from "vitest";
import {
  deleteOrder,
  deletePayment,
  editOrder,
  ORDER_HAS_PAYMENTS,
  orderBalance,
  recordReceivedPayment,
  saveParsedOrder,
} from "./ledger";
import type { LedgerStore, LedgerTables } from "./db";

// Tests for the write paths in ledger.ts. Dexie needs a real IndexedDB, which
// Node does not have, so these run against an in-memory stand-in with the same
// shape and the same all-or-nothing transaction: if the work throws, every table
// goes back to how it was. Dexie's own transactions are not exercised here.

type Row = Record<string, unknown> & { id: number };

/** The few Table calls the ledger makes, over a Map. */
class MemoryTable {
  rows = new Map<number, Row>();
  nextId = 1;

  async add(record: object): Promise<number> {
    const id = this.nextId++;
    this.rows.set(id, { ...record, id } as Row);
    return id;
  }

  async get(id: number): Promise<Row | undefined> {
    const row = this.rows.get(id);
    return row ? copy(row) : undefined;
  }

  async update(id: number, patch: object): Promise<number> {
    const row = this.rows.get(id);
    if (!row) return 0;
    this.rows.set(id, { ...row, ...patch });
    return 1;
  }

  async delete(id: number): Promise<void> {
    this.rows.delete(id);
  }

  async toArray(): Promise<Row[]> {
    return [...this.rows.values()].map(copy);
  }

  where(field: string) {
    return {
      equals: (value: unknown) => ({
        toArray: async () => (await this.toArray()).filter((row) => row[field] === value),
      }),
    };
  }

  save(): { rows: Map<number, Row>; nextId: number } {
    return { rows: new Map([...this.rows].map(([id, row]) => [id, copy(row)])), nextId: this.nextId };
  }

  restore(saved: { rows: Map<number, Row>; nextId: number }): void {
    this.rows = saved.rows;
    this.nextId = saved.nextId;
  }
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const TABLE_NAMES = [
  "customers",
  "products",
  "orders",
  "payments",
  "ingredients",
  "recipes",
  "purchases",
  "expenses",
  "entries",
  "activity",
] as const;

/** A store of in-memory tables whose transactions roll every table back on failure. */
function memoryStore() {
  const tables = Object.fromEntries(TABLE_NAMES.map((name) => [name, new MemoryTable()])) as Record<
    (typeof TABLE_NAMES)[number],
    MemoryTable
  >;
  const all = TABLE_NAMES.map((name) => tables[name]);

  const store: LedgerStore = {
    tables: tables as unknown as LedgerTables,
    async transaction<T>(work: () => Promise<T>): Promise<T> {
      const saved = all.map((table) => table.save());
      try {
        return await work();
      } catch (err) {
        all.forEach((table, i) => table.restore(saved[i]));
        throw err;
      }
    },
  };
  return { store, tables };
}

/** Save the order the tests use: 2 hampers for 3000 in total, so 1500 each. */
async function createOrder(store: LedgerStore): Promise<number> {
  return saveParsedOrder(store, { customer: "Priya", quantity: 2, amount: 3000 }, "Priya, 2 hampers, 3000", "en-IN");
}

describe("creating an order", () => {
  it("writes one created row holding the full new record", async () => {
    const { store, tables } = memoryStore();
    const orderId = await createOrder(store);

    const log = await tables.activity.toArray();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ record_type: "order", record_id: orderId, action: "created", before: null });
    expect(JSON.parse(log[0].after as string)).toMatchObject({
      id: orderId,
      quantity: 2,
      unit_price: 1500,
      status: "pending",
    });
  });
});

describe("editing an order's price", () => {
  it("recalculates the balance and logs only the changed field", async () => {
    const { store, tables } = memoryStore();
    const orderId = await createOrder(store);
    const [order] = await tables.orders.toArray();
    await recordReceivedPayment(store, order.customer_id as number, 1000, "upi");
    expect(await orderBalance(store, orderId)).toBe(2000);

    await editOrder(store, orderId, { quantity: 2, unitPrice: 2000 }); // total 4000, 1000 paid
    expect(await orderBalance(store, orderId)).toBe(3000);

    const activityRows = await tables.activity.toArray();
    const edit = activityRows[activityRows.length - 1];
    expect(edit).toMatchObject({ record_type: "order", record_id: orderId, action: "edited" });
    expect(JSON.parse(edit.before as string)).toEqual({ unit_price: 1500 });
    expect(JSON.parse(edit.after as string)).toEqual({ unit_price: 2000 });
  });

  it("refuses a price whose total is below what is already paid", async () => {
    const { store, tables } = memoryStore();
    const orderId = await createOrder(store);
    const [order] = await tables.orders.toArray();
    await recordReceivedPayment(store, order.customer_id as number, 2000, "cash");

    await expect(editOrder(store, orderId, { quantity: 1, unitPrice: 1000 })).rejects.toThrow(
      "already paid",
    );
    // Nothing changed: still 3000 total, 2000 paid, 1000 due.
    expect(await orderBalance(store, orderId)).toBe(1000);
  });
});

describe("deleting a payment", () => {
  it("restores the order balance and logs the deletion and the balance change", async () => {
    const { store, tables } = memoryStore();
    const orderId = await createOrder(store);
    const [order] = await tables.orders.toArray();
    await recordReceivedPayment(store, order.customer_id as number, 1000, "upi");
    const [payment] = await tables.payments.toArray();
    expect(await orderBalance(store, orderId)).toBe(2000);

    await deletePayment(store, payment.id);

    expect(await orderBalance(store, orderId)).toBe(3000);
    const deletedRow = (await tables.activity.toArray()).find((row) => row.action === "deleted")!;
    expect(deletedRow).toMatchObject({ record_type: "payment", record_id: payment.id });
    expect(JSON.parse(deletedRow.before as string)).toMatchObject({ amount: 1000, order_id: orderId });

    const balanceRows = await tables.activity.toArray();
    const balanceRow = balanceRows[balanceRows.length - 1];
    expect(balanceRow).toMatchObject({ record_type: "order", record_id: orderId, action: "edited" });
    expect(JSON.parse(balanceRow.before as string)).toEqual({ balance: 2000 });
    expect(JSON.parse(balanceRow.after as string)).toEqual({ balance: 3000 });
  });

  it("blocks deleting an order while payments are attached", async () => {
    const { store, tables } = memoryStore();
    const orderId = await createOrder(store);
    const [order] = await tables.orders.toArray();
    await recordReceivedPayment(store, order.customer_id as number, 1000, "upi");

    await expect(deleteOrder(store, orderId)).rejects.toThrow(ORDER_HAS_PAYMENTS);
    expect(await tables.orders.toArray()).toHaveLength(1);
  });
});

describe("a failed log write", () => {
  it("rolls back a new order, its customer and its entry", async () => {
    const { store, tables } = memoryStore();
    tables.activity.add = async () => {
      throw new Error("log write failed");
    };

    await expect(createOrder(store)).rejects.toThrow("log write failed");
    expect(await tables.orders.toArray()).toHaveLength(0);
    expect(await tables.customers.toArray()).toHaveLength(0);
    expect(await tables.entries.toArray()).toHaveLength(0);
  });

  it("keeps the old price when the edit's log write fails", async () => {
    const { store, tables } = memoryStore();
    const orderId = await createOrder(store);
    tables.activity.add = async () => {
      throw new Error("log write failed");
    };

    await expect(editOrder(store, orderId, { quantity: 2, unitPrice: 2000 })).rejects.toThrow("log write failed");
    const [order] = await tables.orders.toArray();
    expect(order).toMatchObject({ quantity: 2, unit_price: 1500 });
  });
});
