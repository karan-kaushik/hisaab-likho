// Home screen: four summary cards, a recent-entries list, and the text box with
// the keyboard-mic note. Save routes the entry (order, payment, purchase or
// expense) and shows a Confirm step; nothing is saved until Confirm is pressed.

import { el } from "../dom";
import { screen, card, summaryCard, emptyState } from "../components";
import { rupees } from "../format";
import { draftFor, routeEntry, type EntryType } from "../intent";
import { confirmPanel, unsurePanel } from "../entryPanels";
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
  const form = el("div", { class: "entry-form" }, [
    el("label", { class: "field-label", text: "Type or speak", attrs: { for: "entry" } }),
    textarea,
    el("p", { class: "note", text: "Tap the keyboard mic to speak in Hindi or English" }),
    status,
    saveBtn,
  ]);
  // The panel shows the choice prompt or the Confirm step in place of the form.
  const panel = el("div", { class: "entry-panel" });

  function showForm(): void {
    panel.replaceChildren();
    form.hidden = false;
  }

  function showPanel(node: HTMLElement): void {
    form.hidden = true;
    panel.replaceChildren(node);
  }

  function showConfirm(type: EntryType, text: string): void {
    showPanel(
      confirmPanel({
        draft: draftFor(type, text),
        text,
        language: lang,
        onSaved: () => ctx.reload(),
        onBack: showForm,
      }),
    );
  }

  function review(): void {
    const text = textarea.value.trim();
    if (!text) {
      status.textContent = "Please type or speak something first.";
      return;
    }
    status.textContent = "";
    const route = routeEntry(text);
    if (route.kind === "unsure") {
      showPanel(unsurePanel(text, (type) => showConfirm(type, text), showForm));
    } else {
      showConfirm(route.type, text);
    }
  }
  saveBtn.addEventListener("click", review);

  const entryCard = card([form, panel]);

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
