// Orders screen: every order with filter chips (All / To make / Delivered). Each
// order can be edited or deleted, and lists its payments, which can be edited or
// deleted too. Every change goes through ledger.ts, so it is logged.

import { el } from "../dom";
import { screen, orderCard, emptyState, openDialog, segmented, type OrderCardOptions } from "../components";
import { quantity, rupees } from "../format";
import { orderList, paymentsByOrder, type OrderFilter, type PaymentRow } from "../queries";
import { dexieStore, type OrderRow } from "../db";
import {
  deleteOrder,
  deletePayment,
  editOrder,
  editPayment,
  ORDER_HAS_PAYMENTS,
  previewPaymentDelete,
} from "../ledger";
import { PAYMENT_MODES } from "./payments";
import type { ScreenContext } from "../nav";

// The selected filter persists across re-renders within the session.
let activeFilter: OrderFilter = "all";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const [{ rows, counts }, payments] = await Promise.all([orderList(activeFilter), paymentsByOrder()]);

  const chips = el("div", { class: "filter-chips" }, [
    filterChip("All", "all", counts.all, ctx),
    filterChip("To make", "to_make", counts.toMake, ctx),
    filterChip("Delivered", "delivered", counts.delivered, ctx),
  ]);

  const list = rows.length
    ? el(
        "div",
        { class: "card-list" },
        rows.map((row) => orderCard(row, actionsFor(row, payments.get(row.id) ?? [], ctx))),
      )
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

/** The Edit / Delete handlers for one order card and its payments. */
function actionsFor(row: OrderRow, payments: PaymentRow[], ctx: ScreenContext): OrderCardOptions {
  return {
    payments,
    onEdit: () => openEditOrder(row, ctx),
    onDelete: () => openDeleteOrder(row, payments, ctx),
    onEditPayment: (payment) => openEditPayment(payment, ctx),
    onDeletePayment: (payment) => void openDeletePayment(payment, row.customer, ctx).catch(showError),
  };
}

function showError(err: unknown): void {
  window.alert(err instanceof Error ? err.message : "Something went wrong.");
}

// --- Small form pieces ----------------------------------------------------

function note(text: string): HTMLElement {
  return el("p", { class: "owe-sub", text });
}

function label(text: string): HTMLElement {
  return el("div", { class: "pay-label", text });
}

function labelled(text: string, input: HTMLElement): HTMLElement {
  return el("label", { class: "pay-field" }, [label(text), input]);
}

function numberInput(value: number): HTMLInputElement {
  const input = el("input", {
    class: "pay-input",
    type: "number",
    attrs: { inputmode: "decimal", min: "0", step: "any" },
  });
  input.value = String(value);
  return input;
}

// --- Orders ----------------------------------------------------------------

function openEditOrder(row: OrderRow, ctx: ScreenContext): void {
  const quantityInput = numberInput(row.quantity);
  const priceInput = numberInput(row.unitPrice);

  openDialog({
    title: "Edit order",
    body: [
      note(`${row.customer} · ${row.product}. The total and balance due follow from these two numbers.`),
      labelled("Quantity (hampers)", quantityInput),
      labelled("Price per hamper (₹)", priceInput),
    ],
    confirmLabel: "Save changes",
    onConfirm: async () => {
      await editOrder(dexieStore, row.id, {
        quantity: Number(quantityInput.value),
        unitPrice: Number(priceInput.value),
      });
      ctx.reload();
    },
  });
}

function openDeleteOrder(row: OrderRow, payments: PaymentRow[], ctx: ScreenContext): void {
  if (payments.length > 0) {
    openDialog({
      title: "Cannot delete this order",
      body: [note(ORDER_HAS_PAYMENTS)],
      confirmLabel: "OK",
      showCancel: false,
      onConfirm: async () => {},
    });
    return;
  }

  openDialog({
    title: "Delete this order?",
    body: [
      note(
        `${row.customer}: ${quantity(row.quantity)} × ${row.product}, total ${rupees(row.total)}, balance due ${rupees(row.balance)}.`,
      ),
      note(
        `The order is removed. Pending and Payments stop counting its ${rupees(row.balance)} balance, and Reports lose its ${rupees(row.total)} revenue and the raw materials it used.`,
      ),
    ],
    confirmLabel: "Delete order",
    danger: true,
    onConfirm: async () => {
      await deleteOrder(dexieStore, row.id);
      ctx.reload();
    },
  });
}

// --- Payments on an order -------------------------------------------------

function openEditPayment(payment: PaymentRow, ctx: ScreenContext): void {
  const amountInput = numberInput(payment.amount);
  let mode = payment.mode;
  const modeChoice = segmented("Payment mode", PAYMENT_MODES, payment.mode, (value) => {
    mode = value;
  });

  openDialog({
    title: "Edit payment",
    body: [labelled("Amount received (₹)", amountInput), label("Payment mode"), modeChoice],
    confirmLabel: "Save changes",
    onConfirm: async () => {
      await editPayment(dexieStore, payment.id, { amount: Number(amountInput.value), mode });
      ctx.reload();
    },
  });
}

async function openDeletePayment(payment: PaymentRow, customer: string, ctx: ScreenContext): Promise<void> {
  // The confirmation states the balance change, worked out by ledger.ts.
  const preview = await previewPaymentDelete(dexieStore, payment.id);
  const body: Node[] = [note(`Remove the ${rupees(payment.amount)} ${payment.modeLabel} payment from ${customer}.`)];
  if (preview.balanceBefore !== null && preview.balanceAfter !== null) {
    body.push(
      note(
        `The order's balance due goes from ${rupees(preview.balanceBefore)} to ${rupees(preview.balanceAfter)}.`,
      ),
    );
  }

  openDialog({
    title: "Delete this payment?",
    body,
    confirmLabel: "Delete payment",
    danger: true,
    onConfirm: async () => {
      await deletePayment(dexieStore, payment.id);
      ctx.reload();
    },
  });
}
