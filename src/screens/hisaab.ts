// Hisaab hub: two cards that open the Reports and Raw materials sections.

import { screen, linkCard } from "../components";
import type { ScreenContext } from "../nav";

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  return screen("Hisaab", [
    linkCard("Reports", "Profit, revenue, costs and your most profitable hamper", () =>
      ctx.navigate("reports"),
    ),
    linkCard(
      "Raw materials",
      "Ingredients bought, used and left, plus next season's shopping list",
      () => ctx.navigate("materials"),
    ),
  ]);
}
