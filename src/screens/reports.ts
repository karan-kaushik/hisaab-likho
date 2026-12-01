// Reports: a period choice, a teal profit card, the money breakdown as bars,
// collected versus pending, and the most profitable hamper. All the arithmetic
// is in money.ts (reached through queries.ts); this file only lays it out.

import { el } from "../dom";
import { card, emptyState, segmented, stat, subScreen } from "../components";
import { rupees } from "../format";
import { barPercents } from "../money";
import { reportData } from "../queries";
import type { Period } from "../dates";
import type { ScreenContext } from "../nav";

const PERIODS: { value: Period; label: string }[] = [
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "season", label: "This season" },
];

// The chosen period survives re-renders while the app is open.
let period: Period = "week";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const { summary, hamper } = await reportData(period);

  const picker = el("div", { class: "period-picker" }, [
    segmented("Report period", PERIODS, period, (value) => {
      period = value;
      ctx.reload();
    }),
  ]);

  const profitCard = card(
    [
      el("span", { class: "profit-label", text: "Profit" }),
      el("span", { class: "profit-value", text: rupees(summary.profit) }),
      el("span", {
        class: "profit-sub",
        text:
          summary.revenue > 0
            ? `${summary.profitPct}% of revenue`
            : "No orders in this period yet",
      }),
    ],
    "profit-card",
  );

  const items = [
    { label: "Revenue", value: summary.revenue, tone: "revenue" },
    { label: "Materials", value: summary.material, tone: "cost" },
    { label: "Labour", value: summary.labor, tone: "cost" },
    { label: "Delivery", value: summary.delivery, tone: "cost" },
    { label: "Other", value: summary.other, tone: "cost" },
  ];
  const widths = barPercents(items.map((item) => item.value));
  const barsCard = card([
    el("h3", { class: "card-title", text: "Money breakdown" }),
    el(
      "ul",
      { class: "bar-list" },
      items.map((item, index) => barRow(item.label, item.value, widths[index], item.tone)),
    ),
  ]);

  const collectedCard = card([
    el("h3", { class: "card-title", text: "Collected and pending" }),
    el("div", { class: "pair-row" }, [
      stat("Collected", rupees(summary.collected), "tone-in"),
      stat("Still pending", rupees(summary.pending), "tone-pending"),
    ]),
  ]);

  const hamperBody = hamper
    ? el("div", { class: "hamper-body" }, [
        el("span", { class: "hamper-name", text: hamper.name }),
        el("span", {
          class: "hamper-sub",
          text: `Sells for ${rupees(hamper.price)} · recipe costs ${rupees(hamper.cost)}`,
        }),
        el("span", { class: "tone-in hamper-profit", text: `Profit ${rupees(hamper.profit)} per hamper` }),
      ])
    : emptyState("Add a recipe under Raw materials to see your most profitable hamper.");
  const hamperCard = card([
    el("h3", { class: "card-title", text: "Most profitable hamper" }),
    hamperBody,
  ]);

  return subScreen("Reports", "Hisaab", () => ctx.navigate("hisaab"), [
    picker,
    profitCard,
    barsCard,
    collectedCard,
    hamperCard,
  ]);
}

/** One bar: a label, its amount and a track whose fill is `percent` wide. */
function barRow(label: string, value: number, percent: number, tone: string): HTMLElement {
  return el("li", { class: "bar-row" }, [
    el("div", { class: "bar-head" }, [
      el("span", { text: label }),
      el("span", { text: rupees(value) }),
    ]),
    el("div", {
      class: "bar-track",
      attrs: { role: "img", "aria-label": `${label} ${rupees(value)}` },
    }, [
      el("div", { class: `bar-fill bar-fill-${tone}`, attrs: { style: `width: ${percent}%` } }),
    ]),
  ]);
}
