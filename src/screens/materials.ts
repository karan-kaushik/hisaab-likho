// Raw materials: this season's spend and each ingredient's bought, used and left,
// with a purchase form. Next season shows growth choices and a shopping list.
// Arithmetic is in money.ts (reached through queries.ts); this file lays it out.

import { el } from "../dom";
import {
  card,
  emptyState,
  linkCard,
  segmented,
  stat,
  subScreen,
  unitSelect,
} from "../components";
import { perUnit, rupees, withUnit } from "../format";
import { savePurchase } from "../db";
import { seasonMaterials } from "../queries";
import { shoppingList, type IngredientTally, type ShoppingRow, type Unit } from "../money";
import type { ScreenContext } from "../nav";

type View = "season" | "next";

const VIEWS: { value: View; label: string }[] = [
  { value: "season", label: "This season" },
  { value: "next", label: "Next season" },
];

// Growth choices for next season, as percentages on top of this season's use.
const GROWTH: { value: string; label: string }[] = [
  { value: "0", label: "Same" },
  { value: "10", label: "Plus 10%" },
  { value: "20", label: "Plus 20%" },
  { value: "30", label: "Plus 30%" },
];

// The chosen view and growth survive re-renders while the app is open.
let view: View = "season";
let growth = 0;

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const { totalSpend, tallies } = await seasonMaterials();

  const viewPicker = el("div", { class: "period-picker" }, [
    segmented("Raw materials view", VIEWS, view, (value) => {
      view = value;
      ctx.reload();
    }),
  ]);

  const recipesLink = linkCard("Recipes", "Ingredients used in each hamper", () =>
    ctx.navigate("recipes"),
  );

  const body =
    view === "season" ? seasonBody(ctx, totalSpend, tallies) : nextSeasonBody(ctx, tallies);

  return subScreen("Raw materials", "Hisaab", () => ctx.navigate("hisaab"), [
    viewPicker,
    recipesLink,
    ...body,
  ]);
}

function seasonBody(ctx: ScreenContext, totalSpend: number, tallies: IngredientTally[]): HTMLElement[] {
  const spendCard = card(
    [
      el("span", { class: "owed-label", text: "Total material spend this season" }),
      el("span", { class: "owed-value tone-out", text: rupees(totalSpend) }),
    ],
    "owed-card",
  );
  return [spendCard, ingredientCard(tallies), purchaseCard(ctx, tallies)];
}

/** Each ingredient: bought, used and left, with a progress bar for used. */
function ingredientCard(tallies: IngredientTally[]): HTMLElement {
  const title = el("h3", { class: "card-title", text: "Ingredients" });
  if (tallies.length === 0) {
    return card([title, emptyState("No ingredients yet. Record a purchase below to start.")]);
  }
  return card([title, el("ul", { class: "ingredient-list" }, tallies.map(ingredientRow))]);
}

function ingredientRow(tally: IngredientTally): HTMLElement {
  const flag = tally.overstocked
    ? el("span", { class: "ingredient-flag", text: "Over 15% left over" })
    : null;

  return el("li", { class: `ingredient-row${tally.overstocked ? " ingredient-leftover" : ""}` }, [
    el("div", { class: "ingredient-head" }, [
      el("span", { class: "ingredient-name", text: tally.name }),
      flag,
    ]),
    el("div", { class: "ingredient-figures" }, [
      stat("Bought", withUnit(tally.bought, tally.unit)),
      stat("Used", withUnit(tally.used, tally.unit)),
      stat("Left", withUnit(tally.left, tally.unit), tally.overstocked ? "tone-pending" : ""),
    ]),
    el(
      "div",
      {
        class: "bar-track",
        attrs: { role: "img", "aria-label": `${tally.name}: ${Math.round(tally.usedPct)}% used` },
      },
      [el("div", { class: "bar-fill bar-fill-used", attrs: { style: `width: ${tally.usedPct}%` } })],
    ),
  ]);
}

/** Record a purchase: matched to an ingredient by name, which sets its latest cost. */
function purchaseCard(ctx: ScreenContext, tallies: IngredientTally[]): HTMLElement {
  const datalist = el(
    "datalist",
    { attrs: { id: "ingredient-names" } },
    tallies.map((tally) => el("option", { attrs: { value: tally.name } })),
  );
  const itemInput = el("input", {
    class: "field-input",
    attrs: {
      list: "ingredient-names",
      placeholder: "Item, e.g. Almonds",
      "aria-label": "Item bought",
      autocomplete: "off",
    },
  });
  const quantityInput = el("input", {
    class: "field-input",
    type: "number",
    attrs: { inputmode: "decimal", min: "0", step: "any", placeholder: "Quantity", "aria-label": "Quantity bought" },
  });
  const unit = unitSelect("kilograms", "Unit");
  const amountInput = el("input", {
    class: "field-input",
    type: "number",
    attrs: { inputmode: "decimal", min: "0", step: "any", placeholder: "Amount paid (₹)", "aria-label": "Amount paid" },
  });
  const status = el("p", { class: "owe-status", attrs: { role: "status" } });
  const saveButton = el("button", { class: "action-btn", type: "button", text: "Save purchase" });

  saveButton.addEventListener("click", async () => {
    saveButton.disabled = true;
    try {
      await savePurchase({
        item: itemInput.value,
        quantity: Number(quantityInput.value),
        unit: unit.value as Unit, // the select only offers valid units
        amount: Number(amountInput.value),
      });
      ctx.reload();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Could not save the purchase.";
      saveButton.disabled = false;
    }
  });

  return card([
    el("h3", { class: "card-title", text: "Record a purchase" }),
    el("p", { class: "note", text: "Each purchase sets the latest cost for its ingredient." }),
    el("div", { class: "form-stack" }, [
      datalist,
      itemInput,
      quantityInput,
      unit,
      amountInput,
      status,
      saveButton,
    ]),
  ]);
}

/** Next season: pick growth, then the amount to buy and its estimated cost. */
function nextSeasonBody(ctx: ScreenContext, tallies: IngredientTally[]): HTMLElement[] {
  const growthPicker = el("div", { class: "period-picker" }, [
    segmented("Planned growth", GROWTH, String(growth), (value) => {
      growth = Number(value);
      ctx.reload();
    }),
  ]);

  const list = shoppingList(tallies, growth);
  const listBody =
    tallies.length === 0
      ? emptyState("No ingredients yet, so there is nothing to buy.")
      : el("ul", { class: "ingredient-list" }, list.rows.map(shoppingRow));

  const listCard = card([
    el("h3", { class: "card-title", text: "Shopping list" }),
    el("p", {
      class: "note",
      text:
        growth === 0
          ? "Same amount as this season, minus what is left."
          : `This season's use plus ${growth}%, minus what is left.`,
    }),
    listBody,
    el("div", { class: "shop-total" }, [
      el("span", { text: "Estimated total" }),
      el("span", { class: "tone-out", text: rupees(list.total) }),
    ]),
  ]);

  return [growthPicker, listCard];
}

function shoppingRow(row: ShoppingRow): HTMLElement {
  return el("li", { class: "shop-row" }, [
    el("div", { class: "shop-main" }, [
      el("span", { class: "ingredient-name", text: row.name }),
      el("span", { class: "shop-sub", text: `${withUnit(row.needed, row.unit)} at ${perUnit(row.unitCost, row.unit)}` }),
    ]),
    el("span", { class: "shop-cost tone-out", text: rupees(row.estimatedCost) }),
  ]);
}
