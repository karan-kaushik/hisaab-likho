// History screen, opened from Settings: every logged change, newest first, with
// a filter by record type. Each row shows when it happened, the action, the
// record type and a short English summary of the change.

import { el } from "../dom";
import { emptyState, subScreen } from "../components";
import { formatDateTime } from "../dates";
import { RECORD_LABELS, RECORD_TYPES } from "../activity";
import { activityList, type HistoryFilter, type HistoryItem } from "../queries";
import type { ScreenContext } from "../nav";

const FILTER_LABELS: Record<HistoryFilter, string> = {
  all: "All",
  order: "Orders",
  payment: "Payments",
  purchase: "Purchases",
  recipe: "Recipes",
  product: "Hamper types",
  expense: "Expenses",
  ingredient: "Ingredients",
};

const FILTERS: HistoryFilter[] = ["all", ...RECORD_TYPES];

// The selected filter persists across re-renders within the session.
let activeFilter: HistoryFilter = "all";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const items = await activityList(activeFilter);

  const chips = el(
    "div",
    { class: "filter-chips", attrs: { role: "group", "aria-label": "Filter by record type" } },
    FILTERS.map((value) => filterChip(value, ctx)),
  );

  const list = items.length
    ? el("ul", { class: "history-list", attrs: { "aria-label": "Activity" } }, items.map(historyRow))
    : emptyState("No activity for this filter yet.");

  return subScreen("History", "Settings", () => ctx.navigate("settings"), [chips, list]);
}

function filterChip(value: HistoryFilter, ctx: ScreenContext): HTMLElement {
  const selected = value === activeFilter;
  const button = el("button", {
    class: `filter-chip${selected ? " filter-chip-active" : ""}`,
    type: "button",
    text: FILTER_LABELS[value],
    attrs: { "aria-pressed": String(selected) },
  });
  button.addEventListener("click", () => {
    activeFilter = value;
    ctx.reload();
  });
  return button;
}

function historyRow(item: HistoryItem): HTMLElement {
  return el("li", { class: "history-row" }, [
    el("div", { class: "history-meta" }, [
      el("span", { class: `history-action history-action-${item.action}`, text: item.action }),
      el("span", { text: RECORD_LABELS[item.recordType] }),
      el("span", { text: formatDateTime(item.when) }),
    ]),
    el("p", { class: "history-summary", text: item.summary }),
  ]);
}
