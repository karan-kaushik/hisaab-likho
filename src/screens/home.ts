// Home screen: four summary cards, a recent-entries list, and the text box
// with the keyboard-mic note. Saving the text box still uses the basic parse.

import { el } from "../dom";
import { screen, card, summaryCard, emptyState } from "../components";
import { rupees } from "../format";
import { parseOrder } from "../parse";
import { dexieStore } from "../db";
import { saveParsedOrder } from "../ledger";
import { homeSummary, recentActivity } from "../queries";
import { getInputLanguage } from "../prefs";
import type { ScreenContext } from "../nav";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const [summary, activity] = await Promise.all([homeSummary(), recentActivity()]);
  const lang = getInputLanguage();

  // --- Four summary cards (money in teal, pending orange) ------------------
  const cards = el("div", { class: "summary-grid" }, [
    summaryCard("Orders today", String(summary.ordersToday), "neutral"),
    summaryCard("Money in", rupees(summary.moneyIn), "in"),
    summaryCard("Money out", rupees(summary.moneyOut), "out"),
    summaryCard("Pending", rupees(summary.pending), "pending"),
  ]);

  // --- Entry box -----------------------------------------------------------
  const textarea = el("textarea", {
    class: "entry",
    lang,
    attrs: { id: "entry", rows: "3", placeholder: "Priya, 2 hampers, 1500" },
  });
  const status = el("p", { class: "status", attrs: { role: "status" } });
  const saveBtn = el("button", { class: "save-btn", type: "button", text: "Save" });

  async function save(): Promise<void> {
    const text = textarea.value.trim();
    if (!text) {
      status.textContent = "Please type or speak something first.";
      return;
    }
    await saveParsedOrder(dexieStore, parseOrder(text), text, lang);
    textarea.value = "";
    ctx.reload();
  }
  saveBtn.addEventListener("click", () => void save());

  const entryCard = card([
    el("label", { class: "field-label", text: "Type or speak", attrs: { for: "entry" } }),
    textarea,
    el("p", { class: "note", text: "Tap the keyboard mic to speak in Hindi or English" }),
    saveBtn,
  ]);

  // --- Recent entries ------------------------------------------------------
  const list = activity.length
    ? el("ul", { class: "activity" }, activity.map(activityRow))
    : emptyState("No entries today yet.");

  const recentCard = card([el("h3", { class: "card-title", text: "Recent entries" }), list]);

  return screen("Hisaab Likho", [cards, entryCard, recentCard]);
}

function activityRow(item: {
  direction: "in" | "out";
  title: string;
  subtitle: string;
  amount: number;
}): HTMLElement {
  return el("li", { class: "activity-row" }, [
    el("div", { class: "activity-main" }, [
      el("span", { class: "activity-title", text: item.title }),
      el("span", { class: "activity-sub", text: item.subtitle }),
    ]),
    el("span", {
      class: `activity-amount tone-${item.direction === "in" ? "in" : "out"}`,
      text: (item.direction === "in" ? "+" : "−") + rupees(item.amount),
    }),
  ]);
}
