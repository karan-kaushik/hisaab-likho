// The two panels the Home entry box shows after Save: the choice prompt for an
// unsure entry, and the Confirm step for a routed one. Nothing is saved until the
// user presses Save on the Confirm step.

import { el } from "./dom";
import { rupees } from "./format";
import { CATEGORY_LABELS } from "./queries";
import { dexieStore } from "./db";
import { PurchaseQuestionError, saveDraft, type PurchaseAnswers } from "./ledger";
import { ENTRY_TYPES, missingFields, type Draft, type EntryType } from "./intent";

const TYPE_LABELS: Record<EntryType, string> = {
  order: "Order",
  payment: "Payment",
  purchase: "Purchase",
  expense: "Expense",
};

/** The unsure prompt: four buttons, one per type. Nothing is saved from here. */
export function unsurePanel(text: string, onPick: (type: EntryType) => void, onBack: () => void): HTMLElement {
  const buttons = ENTRY_TYPES.map((type) =>
    el("button", {
      class: "choice",
      type: "button",
      text: TYPE_LABELS[type],
      attrs: { "data-type": type },
    }),
  );
  buttons.forEach((button, index) => {
    button.addEventListener("click", () => onPick(ENTRY_TYPES[index]));
  });

  return el("div", { class: "entry-review" }, [
    el("p", { class: "entry-question", text: "Not sure: order, payment, purchase or expense?" }),
    el("p", { class: "note", text: `"${text}"` }),
    el("div", { class: "choice-row" }, buttons),
    backButton(onBack),
  ]);
}

/** The Confirm step: the detected type and its fields in English, then Save. */
export function confirmPanel(options: {
  draft: Draft;
  text: string;
  language: string;
  onSaved: () => void;
  onBack: () => void;
}): HTMLElement {
  const { draft, text, language, onSaved, onBack } = options;
  const status = el("p", { class: "status", attrs: { role: "status" } });
  const questions = el("div", { class: "entry-questions" });
  const saveBtn = el("button", { class: "save-btn", type: "button", text: "Save" });
  const answers: PurchaseAnswers = {};

  async function save(): Promise<void> {
    const missing = missingFields(draft);
    if (missing.length > 0) {
      status.textContent = `Add the ${missing.join(", ")} to the entry, then try again.`;
      return;
    }
    saveBtn.disabled = true;
    status.textContent = "";
    questions.replaceChildren();
    try {
      await saveDraft(dexieStore, draft, text, language, answers);
      onSaved();
    } catch (err) {
      saveBtn.disabled = false;
      if (err instanceof PurchaseQuestionError) {
        askPurchaseQuestion(err.question);
      } else {
        status.textContent = err instanceof Error ? err.message : "Could not save this entry.";
      }
    }
  }

  // A purchase can need one answer first: how a kilogram is packed, or how many
  // pieces are in it. Answering saves again straight away.
  function askPurchaseQuestion(question: PurchaseQuestionError["question"]): void {
    if (question === "packed_in") {
      status.textContent = "Answer the question to save this purchase.";
      questions.replaceChildren(
        el("p", { class: "note", text: "How is this packed?" }),
        el("div", { class: "choice-row" }, [
          packChoice("Packed in grams", () => { answers.packedIn = "grams"; void save(); }),
          packChoice("Packed as pieces", () => { answers.packedIn = "pieces"; void save(); }),
        ]),
      );
      return;
    }
    const factor = el("input", { class: "field-input", type: "number", attrs: { min: "0", step: "any", "aria-label": "Pieces per kilogram" } });
    status.textContent = "Answer the question to save this purchase.";
    questions.replaceChildren(
      el("p", { class: "note", text: "How many pieces are in one kilogram?" }),
      factor,
      packChoice("Use this", () => {
        answers.piecesPerKg = Number(factor.value);
        void save();
      }),
    );
  }

  saveBtn.addEventListener("click", () => void save());

  return el("div", { class: "entry-review" }, [
    el("h3", { class: "card-title", text: "Confirm entry" }),
    el("p", { class: "note", text: `Detected as: ${TYPE_LABELS[draft.type]}` }),
    el("dl", { class: "entry-fields" }, draftRows(draft).flatMap(([label, value]) => [
      el("dt", { text: label }),
      el("dd", { text: value }),
    ])),
    questions,
    status,
    el("div", { class: "pay-buttons" }, [backButton(onBack), saveBtn]),
  ]);
}

function packChoice(label: string, onClick: () => void): HTMLElement {
  const button = el("button", { class: "choice", type: "button", text: label });
  button.addEventListener("click", onClick);
  return button;
}

function backButton(onBack: () => void): HTMLElement {
  const button = el("button", { class: "choice", type: "button", text: "Back" });
  button.addEventListener("click", onBack);
  return button;
}

/** The fields of a draft as English label and value pairs, for the Confirm step. */
export function draftRows(draft: Draft): [string, string][] {
  const amount = (value: number | null) => (value === null ? "Missing" : rupees(value));
  switch (draft.type) {
    case "order":
      return [
        ["Customer", draft.parsed.customer || "Customer"],
        ["Hampers", String(draft.parsed.quantity ?? 1)],
        ["Amount", amount(draft.parsed.amount)],
      ];
    case "payment":
      return [
        ["Customer", draft.customer || "Missing"],
        ["Amount", amount(draft.amount)],
        ["Mode", capitalise(draft.mode)],
      ];
    case "purchase":
      return [
        ["Item", draft.item || "Missing"],
        ["Quantity", draft.quantity === null || draft.unit === null ? "Missing" : `${draft.quantity} ${draft.unit}`],
        ["Cost", amount(draft.amount)],
      ];
    case "expense":
      return [
        ["Category", CATEGORY_LABELS[draft.category] ?? "Other"],
        ["Amount", amount(draft.amount)],
      ];
  }
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
