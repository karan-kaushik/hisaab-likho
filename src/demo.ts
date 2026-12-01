// Dev-only demo data. OFF by default and never shipped in a production build.
//
// It runs only when BOTH are true:
//   - this is a Vite dev build (import.meta.env.DEV), and
//   - localStorage flag "hisaab.demo" === "on".
//
// Turn it on from the browser console, then reload:
//   localStorage.setItem("hisaab.demo", "on")
// Turn it off again with:
//   localStorage.removeItem("hisaab.demo")

import { db } from "./db";

const FLAG = "hisaab.demo";

/** True only in a dev build with the demo flag explicitly set on. */
export function demoEnabled(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    return localStorage.getItem(FLAG) === "on";
  } catch {
    return false;
  }
}

const DAY = 24 * 60 * 60 * 1000;

/** Seed a little sample data for manual testing. No-op if data already exists. */
export async function seedDemoData(now: number = Date.now()): Promise<void> {
  const existing = await db.orders.count();
  if (existing > 0) return; // don't double-seed

  await db.transaction(
    "rw",
    db.customers,
    db.products,
    db.orders,
    db.payments,
    db.purchases,
    db.expenses,
    db.entries,
    async () => {
      const priya = (await db.customers.add({ name: "Priya", phone: null, created_at: now })) as number;
      const anil = (await db.customers.add({ name: "Anil", phone: null, created_at: now })) as number;
      const meera = (await db.customers.add({ name: "Meera", phone: null, created_at: now })) as number;

      const deluxe = (await db.products.add({ name: "Deluxe hamper", price: 1500, created_at: now })) as number;
      const mini = (await db.products.add({ name: "Mini hamper", price: 800, created_at: now })) as number;

      // Overdue, part-paid.
      const o1 = (await db.orders.add({
        customer_id: priya,
        product_id: deluxe,
        quantity: 2,
        unit_price: 1500,
        customizations: { add: ["Extra chocolates"], remove: ["Cashews"] },
        status: "pending",
        delivery_date: now - 2 * DAY,
        created_at: now - 5 * DAY,
      })) as number;
      await db.payments.add({ order_id: o1, direction: "in", amount: 1000, mode: "upi", created_at: now - 5 * DAY });

      // Due today, unpaid.
      await db.orders.add({
        customer_id: anil,
        product_id: mini,
        quantity: 4,
        unit_price: 800,
        customizations: null,
        status: "pending",
        delivery_date: now,
        created_at: now - 2 * DAY,
      });

      // Due this week, delivered and fully paid.
      const o3 = (await db.orders.add({
        customer_id: meera,
        product_id: deluxe,
        quantity: 1,
        unit_price: 1500,
        customizations: null,
        status: "completed",
        delivery_date: now + 3 * DAY,
        created_at: now - 1 * DAY,
      })) as number;
      await db.payments.add({ order_id: o3, direction: "in", amount: 1500, mode: "cash", created_at: now });

      await db.purchases.add({
        item: "Cashews",
        quantity: 2,
        unit: "kg",
        ingredient_id: null,
        amount: 1800,
        created_at: now,
      });
      await db.expenses.add({ amount: 300, category: "delivery", mode: "cash", note: "Auto", created_at: now });

      await db.entries.add({
        transcript: "Priya 2 deluxe hampers 3000",
        extracted: { customer: "Priya", quantity: 2, amount: 3000 },
        model: null,
        language: "hi-IN",
        created_at: now - 5 * DAY,
      });
    },
  );
}
