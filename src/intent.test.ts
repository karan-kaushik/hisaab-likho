import { describe, it, expect } from "vitest";
import { draftFor, missingFields, routeEntry } from "./intent";

// Tests for the entry router. The "choice prompt" is shown by the Home screen
// whenever routeEntry returns "unsure", so these cover the decision itself.

describe("routeEntry and draftFor", () => {
  it("'500 for labour' is an expense in category labor for 500", () => {
    const route = routeEntry("500 for labour");
    expect(route).toEqual({ kind: "decided", type: "expense" });

    const draft = draftFor("expense", "500 for labour");
    expect(draft).toEqual({ type: "expense", category: "labor", amount: 500 });
  });

  it("'300 for delivery' is an expense in category delivery for 300", () => {
    expect(routeEntry("300 for delivery")).toEqual({ kind: "decided", type: "expense" });

    const draft = draftFor("expense", "300 for delivery");
    expect(draft).toEqual({ type: "expense", category: "delivery", amount: 300 });
  });

  it("'Sharma ji ka order, 6 hamper, 9000 total' stays an order", () => {
    const text = "Sharma ji ka order, 6 hamper, 9000 total";
    expect(routeEntry(text)).toEqual({ kind: "decided", type: "order" });

    const draft = draftFor("order", text);
    expect(draft.type).toBe("order");
    if (draft.type !== "order") return;
    expect(draft.parsed.customer).toBe("Sharma");
    expect(draft.parsed.quantity).toBe(6);
    expect(draft.parsed.amount).toBe(9000);
  });

  it("'Mehta ji paid 3000 UPI' is a payment from Mehta for 3000 by UPI", () => {
    const text = "Mehta ji paid 3000 UPI";
    expect(routeEntry(text)).toEqual({ kind: "decided", type: "payment" });

    const draft = draftFor("payment", text);
    expect(draft).toEqual({ type: "payment", customer: "Mehta", amount: 3000, mode: "upi" });
    expect(missingFields(draft)).toEqual([]);
  });

  it("an ambiguous sentence asks the user to choose", () => {
    // "paid" is a payment word and "labour" is an expense word.
    const route = routeEntry("Mehta paid 500 for labour");
    expect(route.kind).toBe("unsure");
    if (route.kind !== "unsure") return;
    expect(route.matches).toEqual(["payment", "expense"]);
  });

  it("'Bought 2 kg almonds for 1500' is a purchase with quantity, unit and cost", () => {
    const text = "Bought 2 kg almonds for 1500";
    expect(routeEntry(text)).toEqual({ kind: "decided", type: "purchase" });

    const draft = draftFor("purchase", text);
    expect(draft).toEqual({ type: "purchase", item: "almonds", quantity: 2, unit: "kilograms", amount: 1500 });
    expect(missingFields(draft)).toEqual([]);
  });

  it("matches whole words only, so 'unpaid' is not a payment", () => {
    expect(routeEntry("Sharma ji unpaid, 6 hamper")).toEqual({ kind: "decided", type: "order" });
  });
});
