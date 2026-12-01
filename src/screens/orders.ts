// Orders screen: every order with filter chips (All / To make / Delivered).

import { el } from "../dom";
import { screen, orderCard, emptyState } from "../components";
import { orderList, type OrderFilter } from "../queries";
import type { ScreenContext } from "../nav";

// The selected filter persists across re-renders within the session.
let activeFilter: OrderFilter = "all";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const { rows, counts } = await orderList(activeFilter);

  const chips = el("div", { class: "filter-chips" }, [
    filterChip("All", "all", counts.all, ctx),
    filterChip("To make", "to_make", counts.toMake, ctx),
    filterChip("Delivered", "delivered", counts.delivered, ctx),
  ]);

  const list = rows.length
    ? el("div", { class: "card-list" }, rows.map((row) => orderCard(row)))
    : emptyState("No orders here yet.");

  return screen("Orders", [chips, list]);
}

function filterChip(
  label: string,
  value: OrderFilter,
  count: number,
  ctx: ScreenContext,
): HTMLElement {
  const button = el("button", {
    class: `filter-chip${value === activeFilter ? " filter-chip-active" : ""}`,
    type: "button",
    text: `${label} (${count})`,
  });
  button.addEventListener("click", () => {
    activeFilter = value;
    ctx.reload();
  });
  return button;
}
