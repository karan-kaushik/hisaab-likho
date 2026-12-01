// Payments screen: the total still owed, and one card per customer who owes.
// Each card can record a payment (Mark received) or send a reminder on WhatsApp.
// Phone numbers are never stored; reminders go through the share sheet.

import { el } from "../dom";
import { screen, card, emptyState } from "../components";
import { rupees } from "../format";
import { balancesByCustomer, type CustomerBalance } from "../queries";
import { dexieStore } from "../db";
import { recordReceivedPayment } from "../ledger";
import type { ScreenContext } from "../nav";

// Payment modes offered for money received. No GPay option by design.
export const PAYMENT_MODES: { value: string; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "bank", label: "Bank transfer" },
];

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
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
        items.map((item) => owedCard(item, ctx)),
      )
    : emptyState("No pending balances. Everyone's paid up.");

  return screen("Payments", [totalCard, list]);
}

/** One customer's card: name, balance due, and the two actions. */
function owedCard(item: CustomerBalance, ctx: ScreenContext): HTMLElement {
  const feedback = el("p", { class: "owe-status", attrs: { role: "status" } });

  const receivedButton = el("button", {
    class: "action-btn",
    type: "button",
    text: "Mark received",
  });
  receivedButton.addEventListener("click", () => openReceiveDialog(item, ctx));

  const remindButton = el("button", {
    class: "action-btn action-btn-outline",
    type: "button",
    text: "Remind on WhatsApp",
  });
  remindButton.addEventListener("click", () => void remind(item, feedback));

  // Orders with no customer link cannot take a payment.
  receivedButton.disabled = item.customerId == null;

  return card(
    [
      el("div", { class: "owe-row" }, [
        el("span", { class: "owe-customer", text: item.customer }),
        el("span", { class: "owe-amount tone-pending", text: rupees(item.balance) }),
      ]),
      el("div", { class: "owe-actions" }, [receivedButton, remindButton]),
      feedback,
    ],
    "owe-card",
  );
}

/** Open the Mark received confirmation, pre-filled with the full balance. */
function openReceiveDialog(item: CustomerBalance, ctx: ScreenContext): void {
  if (item.customerId == null) return;
  const customerId = item.customerId;
  const balance = item.balance;

  const dialog = el("dialog", { class: "pay-dialog" });
  let mode = "cash";

  const amountInput = el("input", {
    class: "pay-input",
    type: "number",
    attrs: { inputmode: "decimal", min: "1", "aria-label": "Amount received" },
  });
  amountInput.value = String(balance);

  const error = el("p", { class: "pay-error", attrs: { role: "alert" } });

  const modeButtons = PAYMENT_MODES.map((option) => {
    const button = el("button", {
      class: "choice",
      type: "button",
      text: option.label,
      attrs: { "aria-pressed": "false" },
    });
    button.addEventListener("click", () => {
      mode = option.value;
      for (const other of modeButtons) {
        const selected = other === button;
        other.classList.toggle("choice-active", selected);
        other.setAttribute("aria-pressed", String(selected));
      }
    });
    return button;
  });
  // Cash is the default selection.
  modeButtons[0].classList.add("choice-active");
  modeButtons[0].setAttribute("aria-pressed", "true");

  const cancelButton = el("button", { class: "choice", type: "button", text: "Cancel" });
  cancelButton.addEventListener("click", () => dialog.close());

  const confirmButton = el("button", { class: "action-btn", type: "button", text: "Confirm" });
  confirmButton.addEventListener("click", async () => {
    const amount = Number(amountInput.value);
    if (!Number.isFinite(amount) || amount <= 0) {
      error.textContent = "Enter an amount above zero.";
      return;
    }
    if (amount > balance) {
      error.textContent = `Amount is more than the ${rupees(balance)} due.`;
      return;
    }

    confirmButton.disabled = true;
    try {
      await recordReceivedPayment(dexieStore, customerId, amount, mode);
      dialog.close();
      ctx.reload();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : "Could not record the payment.";
      confirmButton.disabled = false;
    }
  });

  const form = el("div", { class: "pay-form" }, [
    el("h3", { class: "pay-title", text: "Mark received" }),
    el("p", { class: "owe-sub", text: `From ${item.customer} · Balance due ${rupees(balance)}` }),
    el("label", { class: "pay-field" }, [
      el("span", { class: "pay-label", text: "Amount received (₹)" }),
      amountInput,
    ]),
    el("div", { class: "pay-label", text: "Payment mode" }),
    el("div", { class: "choice-row", attrs: { role: "group", "aria-label": "Payment mode" } }, modeButtons),
    error,
    el("div", { class: "pay-buttons" }, [cancelButton, confirmButton]),
  ]);

  dialog.append(form);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  amountInput.select();
}

/** The reminder text: the customer's name and the amount still due. */
export function reminderText(customer: string, balance: number): string {
  return `Hi ${customer}, a friendly reminder that ${rupees(balance)} is still due on your orders with us. Thank you!`;
}

/**
 * Share the reminder via the share sheet (WhatsApp is one of its targets). If
 * sharing is unavailable, copy the text instead. No WhatsApp API is called.
 */
async function remind(item: CustomerBalance, feedback: HTMLElement): Promise<void> {
  const text = reminderText(item.customer, item.balance);
  feedback.textContent = "";

  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ text });
      return;
    } catch (err) {
      // The user closing the share sheet is not a failure; nothing to do.
      if (err instanceof DOMException && err.name === "AbortError") return;
      // Any other failure falls through to copying the text.
    }
  }

  try {
    await navigator.clipboard.writeText(text);
    feedback.textContent = "Message copied";
  } catch {
    feedback.textContent = "Could not copy the message.";
  }
}
