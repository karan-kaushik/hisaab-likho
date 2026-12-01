// Pending screen: undelivered orders grouped as Overdue / Today / This week /
// Later, sorted by delivery date. Each card can be marked delivered.

import { el } from "../dom";
import { screen, card, orderCard, emptyState } from "../components";
import { pendingGroups } from "../queries";
import { dexieStore } from "../db";
import { markDelivered } from "../ledger";
import type { ScreenContext } from "../nav";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const groups = await pendingGroups();

  async function onMarkDelivered(orderId: number): Promise<void> {
    await markDelivered(dexieStore, orderId);
    ctx.reload();
  }

  if (groups.length === 0) {
    return screen("Pending", [emptyState("Nothing pending — all caught up.")]);
  }

  const sections = groups.map((group) =>
    card(
      [
        el("h3", { class: "group-title", text: `${group.label} (${group.rows.length})` }),
        el(
          "div",
          { class: "card-list" },
          group.rows.map((row) => orderCard(row, { onMarkDelivered: (id) => void onMarkDelivered(id) })),
        ),
      ],
      "group-card",
    ),
  );

  return screen("Pending", sections);
}
