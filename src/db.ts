import Dexie, { type Table } from "dexie";

// A saved order, stored locally in the browser via IndexedDB (Dexie).
export interface Order {
  id?: number;
  text: string; // the original typed or spoken text
  customer: string;
  quantity: number | null;
  amount: number | null;
  createdAt: number; // epoch milliseconds
}

class HisaabDatabase extends Dexie {
  orders!: Table<Order, number>;

  constructor() {
    super("hisaab-likho");
    this.version(1).stores({
      // Auto-incrementing id, indexed by createdAt for ordering.
      orders: "++id, createdAt",
    });
  }
}

export const db = new HisaabDatabase();

/** Save one order and return its new id. */
export async function addOrder(order: Omit<Order, "id">): Promise<number> {
  return db.orders.add(order as Order);
}

/** Return all saved orders, newest first. */
export async function allOrders(): Promise<Order[]> {
  return db.orders.orderBy("createdAt").reverse().toArray();
}
