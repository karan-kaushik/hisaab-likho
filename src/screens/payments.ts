// Payments screen: the total still owed, and one card per customer who owes.

import { el } from "../dom";
import { screen, card, emptyState } from "../components";
import { rupees } from "../format";
import { balancesByCustomer } from "../queries";
import type { ScreenContext } from "../nav";

export async function render(_ctx: ScreenContext): Promise<HTMLElement> {
  const { total, items } = await balancesByCustomer();

  const totalCard = card(
    [
      el("span", { class: "owed-label", text: "Total still owed" }),
      el("span", { class: "owed-value tone-pending", text: rupees(total) }),
    ],
    "owed-card",
  );

  const list = items.length
    ? el(
        "div",
        { class: "card-list" },
        items.map((item) =>
          card(
            [
              el("div", { class: "owe-row" }, [
                el("div", { class: "owe-main" }, [
                  el("span", { class: "owe-customer", text: item.customer }),
                  el("span", {
                    class: "owe-sub",
                    text: `${item.orders} ${item.orders === 1 ? "order" : "orders"}`,
                  }),
                ]),
                el("span", { class: "owe-amount tone-pending", text: rupees(item.balance) }),
              ]),
            ],
            "owe-card",
          ),
        ),
      )
    : emptyState("No pending balances. Everyone's paid up.");

  return screen("Payments", [totalCard, list]);
}
