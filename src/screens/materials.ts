// Raw materials: this season's spend and each ingredient's bought, used and left
// in its counting unit (grams or pieces), with how it is packed and a purchase
// form. Next season shows growth choices and a shopping list.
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
import { costRate, quantity, rupees, withUnit } from "../format";
import { dexieStore } from "../db";
import { PurchaseQuestionError, savePurchase, setPiecesPerKg } from "../ledger";
import { seasonMaterials } from "../queries";
import {
  COUNT_UNITS,
  PURCHASE_UNITS,
  shoppingList,
  type CountUnit,
  type IngredientTally,
  type PurchaseUnit,
  type ShoppingRow,
} from "../money";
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

// The chosen view, growth and open factor editor survive re-renders while the app is open.
let view: View = "season";
let growth = 0;
let editingId: number | null = null;

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const { totalSpend, tallies } = await seasonMaterials();

  const viewPicker = el("div", { class: "period-picker" }, [
    segmented("Raw materials view", VIEWS, view, (value) => {
      view = value;
      ctx.reload();
    }),
  ]);

  const recipesLink = linkCard("Recipes", "Quantity of each ingredient in a hamper", () =>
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
  return [spendCard, ingredientCard(ctx, tallies), purchaseCard(ctx, tallies)];
}

/** Each ingredient: how it is packed, bought, used and left, with a progress bar for used. */
function ingredientCard(ctx: ScreenContext, tallies: IngredientTally[]): HTMLElement {
  const title = el("h3", { class: "card-title", text: "Ingredients" });
  if (tallies.length === 0) {
    return card([title, emptyState("No ingredients yet. Record a purchase below to start.")]);
  }
  return card([title, el("ul", { class: "ingredient-list" }, tallies.map((tally) => ingredientRow(tally, ctx)))]);
}

function ingredientRow(tally: IngredientTally, ctx: ScreenContext): HTMLElement {
  const flag = tally.overstocked
    ? el("span", { class: "ingredient-flag", text: "Over 15% left over" })
    : null;
  const unit = tally.countedIn ?? "pieces";

  return el("li", { class: `ingredient-row${tally.overstocked ? " ingredient-leftover" : ""}` }, [
    el("div", { class: "ingredient-head" }, [
      el("span", { class: "ingredient-name", text: tally.name }),
      flag,
    ]),
    packingBlock(tally, ctx),
    el("div", { class: "ingredient-figures" }, [
      stat("Bought", withUnit(tally.bought, unit)),
      stat("Used", withUnit(tally.used, unit)),
      stat("Left", withUnit(tally.left, unit), tally.overstocked ? "tone-pending" : ""),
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

/**
 * The line under an ingredient's name saying how it is packed. A kilogram packed
 * as pieces shows its factor ("24 pieces per kg") with an Edit control that opens
 * the editor inline. Nothing is shown for an ingredient with no purchase yet.
 */
function packingBlock(tally: IngredientTally, ctx: ScreenContext): HTMLElement | null {
  if (tally.countedIn == null) {
    return tally.purchaseUnit ? el("p", { class: "factor-text", text: "Packing not set yet" }) : null;
  }
  if (tally.countedIn === "grams") {
    return el("p", { class: "factor-text", text: "Packed in grams" });
  }
  if (tally.purchaseUnit !== "kilograms") {
    return el("p", { class: "factor-text", text: "Packed in pieces" });
  }

  const label =
    tally.piecesPerKg == null
      ? el("span", { class: "factor-missing", text: "Pieces per kg not set yet" })
      : el("span", { class: "factor-text", text: `${quantity(tally.piecesPerKg)} pieces per kg` });

  const edit = el("button", {
    class: "factor-btn",
    type: "button",
    text: tally.piecesPerKg == null ? "Set" : "Edit",
  });
  edit.addEventListener("click", () => {
    editingId = tally.ingredientId;
    ctx.reload();
  });

  const row = el("div", { class: "factor-row" }, [label, edit]);
  return el("div", { class: "factor-block" }, [
    row,
    editingId === tally.ingredientId ? factorEditor(tally, ctx) : null,
  ]);
}

/** Inline editor for one ingredient's pieces per kilogram. */
function factorEditor(tally: IngredientTally, ctx: ScreenContext): HTMLElement {
  const input = el("input", {
    class: "field-input",
    type: "number",
    attrs: {
      inputmode: "decimal",
      min: "0",
      step: "any",
      placeholder: "Pieces in one kilogram",
      "aria-label": `Pieces in one kilogram of ${tally.name}`,
    },
  });
  if (tally.piecesPerKg != null) input.value = String(tally.piecesPerKg);

  const status = el("p", { class: "owe-status", attrs: { role: "status" } });
  const save = el("button", { class: "action-btn", type: "button", text: "Save factor" });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await setPiecesPerKg(dexieStore, tally.ingredientId, Number(input.value));
      editingId = null;
      ctx.reload();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Could not save the factor.";
      save.disabled = false;
    }
  });

  const cancel = el("button", { class: "action-btn action-btn-outline", type: "button", text: "Cancel" });
  cancel.addEventListener("click", () => {
    editingId = null;
    ctx.reload();
  });

  return el("div", { class: "form-stack factor-editor" }, [
    el("p", { class: "factor-question", text: "How many pieces in one kilogram?" }),
    input,
    status,
    save,
    cancel,
  ]);
}

/**
 * Record a purchase: matched to an ingredient by name, which sets its latest cost
 * per counting unit. A kilogram bought for the first time asks how it is packed.
 * A kilogram packed as pieces asks how many pieces are in one kilogram. Nothing is
 * saved until those questions are answered.
 */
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
  const unit = unitSelect<PurchaseUnit>("kilograms", PURCHASE_UNITS, "Unit");
  const amountInput = el("input", {
    class: "field-input",
    type: "number",
    attrs: { inputmode: "decimal", min: "0", step: "any", placeholder: "Amount paid (₹)", "aria-label": "Amount paid" },
  });

  const packed = unitSelect<CountUnit>("grams", COUNT_UNITS, "How is it packed");
  const packedRow = el("div", { class: "form-stack", attrs: { hidden: "" } }, [
    el("p", { class: "factor-question", text: "How is it packed?" }),
    packed,
  ]);

  const factorInput = el("input", {
    class: "field-input",
    type: "number",
    attrs: {
      inputmode: "decimal",
      min: "0",
      step: "any",
      placeholder: "Pieces in one kilogram",
      "aria-label": "How many pieces in one kilogram",
    },
  });
  const factorRow = el("div", { class: "form-stack", attrs: { hidden: "" } }, [
    el("p", { class: "factor-question", text: "How many pieces in one kilogram?" }),
    factorInput,
  ]);

  unit.addEventListener("change", () => {
    if (unit.value !== "kilograms") {
      packedRow.hidden = true;
      factorRow.hidden = true;
    }
  });

  const status = el("p", { class: "owe-status", attrs: { role: "status" } });
  const saveButton = el("button", { class: "action-btn", type: "button", text: "Save purchase" });

  saveButton.addEventListener("click", async () => {
    saveButton.disabled = true;
    const isKilograms = unit.value === "kilograms";
    try {
      await savePurchase(dexieStore, {
        item: itemInput.value,
        quantity: Number(quantityInput.value),
        unit: unit.value as PurchaseUnit, // the select only offers valid units
        amount: Number(amountInput.value),
        packedIn: isKilograms && !packedRow.hidden ? (packed.value as CountUnit) : null,
        piecesPerKg: isKilograms && !factorRow.hidden ? Number(factorInput.value) : null,
      });
      ctx.reload();
    } catch (err) {
      if (err instanceof PurchaseQuestionError && err.question === "packed_in") {
        packedRow.hidden = false;
        packed.focus();
        status.textContent = "Choose how it is packed to save this purchase.";
      } else if (err instanceof PurchaseQuestionError) {
        factorRow.hidden = false;
        factorInput.focus();
        status.textContent = "Answer the question above to save this purchase.";
      } else {
        status.textContent = err instanceof Error ? err.message : "Could not save the purchase.";
      }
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
      packedRow,
      factorRow,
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
  const unit = row.countedIn ?? "pieces";
  return el("li", { class: "shop-row" }, [
    el("div", { class: "shop-main" }, [
      el("span", { class: "ingredient-name", text: row.name }),
      el("span", { class: "shop-sub", text: `${withUnit(row.needed, unit)} at ${costRate(row.unitCost, unit)}` }),
    ]),
    el("span", { class: "shop-cost tone-out", text: rupees(row.estimatedCost) }),
  ]);
}
