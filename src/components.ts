// Shared UI pieces the screens reuse. Build-only (no data access); the screens
// pass in already-computed numbers.

import { el } from "./dom";
import { formatDate } from "./dates";
import { rupees, quantity } from "./format";
import type { OrderRow } from "./db";
import type { PaymentRow } from "./queries";
/** A unit picker over `units`, preset to `value`. */
export function unitSelect<T extends string>(value: T, units: readonly T[], label: string): HTMLSelectElement {
  const select = el("select", { class: "field-input", attrs: { "aria-label": label } });
  for (const unit of units) {
    const option = el("option", { text: unit, attrs: { value: unit } });
    option.selected = unit === value;
    select.append(option);
  }
  return select;
}

export type Tone = "in" | "out" | "pending" | "neutral";

/** A screen heading with a card. */
export function screen(title: string, children: (Node | null)[]): HTMLElement {
  return el("section", { class: "screen" }, [
    el("h2", { class: "screen-title", text: title }),
    ...children,
  ]);
}

/**
 * A section screen with a back button on top. `onBack` is called when it is
 * tapped; the screens pass a navigate call to their parent.
 */
export function subScreen(
  title: string,
  backLabel: string,
  onBack: () => void,
  children: (Node | null)[],
): HTMLElement {
  const back = el("button", { class: "back-btn", type: "button", text: `← Back to ${backLabel}` });
  back.addEventListener("click", onBack);
  return screen(title, [el("div", { class: "back-row" }, [back]), ...children]);
}

/** A large tappable card that opens another section. */
export function linkCard(title: string, subtitle: string, onOpen: () => void): HTMLElement {
  const button = el("button", { class: "hub-card", type: "button" }, [
    el("span", { class: "hub-title", text: title }),
    el("span", { class: "hub-sub", text: subtitle }),
  ]);
  button.addEventListener("click", onOpen);
  return button;
}

/** A label above a value, for small figure pairs. `tone` colours the value. */
export function stat(label: string, value: string, tone = ""): HTMLElement {
  return el("div", { class: "stat" }, [
    el("span", { class: "stat-label", text: label }),
    el("span", { class: `stat-value ${tone}`.trim(), text: value }),
  ]);
}

/** A row of mutually exclusive buttons (segmented control). */
export function segmented<T extends string>(
  label: string,
  options: { value: T; label: string }[],
  active: T,
  onPick: (value: T) => void,
): HTMLElement {
  const buttons = options.map((option) => {
    const selected = option.value === active;
    const button = el("button", {
      class: `choice${selected ? " choice-active" : ""}`,
      type: "button",
      text: option.label,
      attrs: { "aria-pressed": String(selected) },
    });
    button.addEventListener("click", () => {
      for (const other of buttons) {
        const on = other === button;
        other.classList.toggle("choice-active", on);
        other.setAttribute("aria-pressed", String(on));
      }
      onPick(option.value);
    });
    return button;
  });
  return el("div", { class: "choice-row", attrs: { role: "group", "aria-label": label } }, buttons);
}

/** A labelled card for a section of a screen. */
export function card(children: (Node | null)[], className = ""): HTMLElement {
  return el("div", { class: `card ${className}`.trim() }, children);
}

/** One Home summary card: a label and a toned value. */
export function summaryCard(label: string, value: string, tone: Tone): HTMLElement {
  return el("div", { class: "summary-card" }, [
    el("span", { class: "summary-label", text: label }),
    el("span", { class: `summary-value tone-${tone}`, text: value }),
  ]);
}

/** A small customization chip (added / removed item). */
export function chip(text: string, kind: "add" | "remove"): HTMLElement {
  return el("span", { class: `chip chip-${kind}`, text: kind === "remove" ? `No ${text}` : text });
}

/** An empty-state line. */
export function emptyState(message: string): HTMLElement {
  return el("p", { class: "empty", text: message });
}

export interface OrderCardOptions {
  // When set, a "Mark delivered" button is shown for undelivered orders.
  onMarkDelivered?: (orderId: number) => void;
  // When set, Edit and Delete buttons are shown for the order.
  onEdit?: () => void;
  onDelete?: () => void;
  // The order's payments, each with Edit and Delete when those handlers are set.
  payments?: PaymentRow[];
  onEditPayment?: (payment: PaymentRow) => void;
  onDeletePayment?: (payment: PaymentRow) => void;
}

/**
 * An order card: customer, product, quantity, delivery date, total and balance
 * due. Used by the Orders and Pending screens.
 */
export function orderCard(row: OrderRow, options: OrderCardOptions = {}): HTMLElement {
  const chips = row.chips.length
    ? el("div", { class: "chips" }, row.chips.map((c) => chip(c.text, c.kind)))
    : null;

  const balanceLine = el("div", { class: "order-money" }, [
    el("span", { class: "order-total", text: `Total ${rupees(row.total)}` }),
    row.balance > 0
      ? el("span", { class: "order-balance tone-pending", text: `Balance ${rupees(row.balance)}` })
      : el("span", { class: "order-balance tone-in", text: "Paid" }),
  ]);

  let footer: HTMLElement | null = null;
  if (row.delivered) {
    footer = el("span", { class: "badge badge-done", text: "Delivered" });
  } else if (options.onMarkDelivered) {
    const button = el("button", { class: "mark-btn", type: "button", text: "Mark delivered" });
    button.addEventListener("click", () => options.onMarkDelivered!(row.id));
    footer = button;
  }

  const paymentList = options.payments?.length
    ? el(
        "ul",
        { class: "pay-list", attrs: { "aria-label": "Payments on this order" } },
        options.payments.map((payment) => paymentLine(payment, options)),
      )
    : null;

  const actions = options.onEdit || options.onDelete
    ? el("div", { class: "card-actions" }, [
        options.onEdit ? smallButton("Edit order", options.onEdit) : null,
        options.onDelete ? smallButton("Delete order", options.onDelete, true) : null,
      ])
    : null;

  return card(
    [
      el("div", { class: "order-head" }, [
        el("span", { class: "order-customer", text: row.customer }),
        el("span", { class: "order-date", text: formatDate(row.deliveryDate) }),
      ]),
      el("div", {
        class: "order-sub",
        text: `${row.product} · Qty ${quantity(row.quantity)}`,
      }),
      chips,
      balanceLine,
      paymentList,
      actions,
      footer,
    ],
    "order-card",
  );
}

/** A small button for an action on a card. `danger` marks a delete. */
function smallButton(label: string, onClick: () => void, danger = false): HTMLElement {
  const button = el("button", {
    class: danger ? "small-btn small-btn-danger" : "small-btn",
    type: "button",
    text: label,
  });
  button.addEventListener("click", onClick);
  return button;
}

/** One payment on an order: amount, mode, date, and Edit / Delete when wired. */
function paymentLine(payment: PaymentRow, options: OrderCardOptions): HTMLElement {
  const buttons: HTMLElement[] = [];
  if (options.onEditPayment) {
    buttons.push(smallButton("Edit", () => options.onEditPayment!(payment)));
  }
  if (options.onDeletePayment) {
    buttons.push(smallButton("Delete", () => options.onDeletePayment!(payment), true));
  }
  return el("li", { class: "pay-line" }, [
    el("span", {
      class: "pay-line-text",
      text: `${rupees(payment.amount)} · ${payment.modeLabel} · ${formatDate(payment.createdAt)}`,
    }),
    el("span", { class: "pay-line-actions" }, buttons),
  ]);
}

export interface DialogOptions {
  title: string;
  body: Node[];
  confirmLabel: string;
  danger?: boolean; // red confirm button, for deletes
  showCancel?: boolean; // default true; false leaves only the confirm button
  // Runs on confirm. If it throws, the message is shown and the dialog stays open.
  onConfirm: () => Promise<void>;
}

/** A modal dialog with a title, a body, and Cancel / confirm buttons. */
export function openDialog(options: DialogOptions): void {
  const dialog = el("dialog", { class: "pay-dialog" });
  const error = el("p", { class: "pay-error", attrs: { role: "alert" } });

  const confirm = el("button", {
    class: options.danger ? "danger-btn" : "action-btn",
    type: "button",
    text: options.confirmLabel,
  });
  confirm.addEventListener("click", async () => {
    confirm.disabled = true;
    error.textContent = "";
    try {
      await options.onConfirm();
      dialog.close();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : "Something went wrong.";
      confirm.disabled = false;
    }
  });

  const buttons: HTMLElement[] = [];
  if (options.showCancel !== false) {
    const cancel = el("button", { class: "choice", type: "button", text: "Cancel" });
    cancel.addEventListener("click", () => dialog.close());
    buttons.push(cancel);
  }
  buttons.push(confirm);

  dialog.append(
    el("div", { class: "pay-form" }, [
      el("h3", { class: "pay-title", text: options.title }),
      ...options.body,
      error,
      el("div", { class: "pay-buttons" }, buttons),
    ]),
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
