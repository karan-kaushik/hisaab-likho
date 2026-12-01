// Recipes: pick a hamper type (or add one), then list the ingredients it uses
// per hamper, each in grams or pieces (as the ingredient is packed). Costs come
// from purchases, not from anything typed here.

import { el } from "../dom";
import { card, emptyState, segmented, subScreen, unitSelect } from "../components";
import { rupees } from "../format";
import { addProduct, saveRecipe, setBoxCost, type Product, type RecipeLineInput } from "../db";
import { ingredientNames, productList, recipeFor, type RecipeRowData } from "../queries";
import { COUNT_UNITS, type CountUnit } from "../money";
import type { ScreenContext } from "../nav";

// The chosen hamper survives re-renders while the app is open.
let selectedId: number | null = null;
// A one-line confirmation, shown on the next render only.
let notice: string | null = null;

export async function render(ctx: ScreenContext): Promise<HTMLElement> {
  const [products, names] = await Promise.all([productList(), ingredientNames()]);
  const current = products.find((p) => p.id === selectedId) ?? products[0] ?? null;

  const message = notice;
  notice = null;

  const sections: (HTMLElement | null)[] = [];
  if (message) sections.push(el("p", { class: "status-ok", text: message, attrs: { role: "status" } }));
  sections.push(productCard(products, current, ctx));
  if (current) {
    sections.push(boxCard(current, ctx));
    sections.push(await editorCard(current, names, ctx));
  }
  sections.push(newProductCard(ctx));

  return subScreen("Recipes", "Raw materials", () => ctx.navigate("materials"), sections);
}

/** The hamper picker. */
function productCard(products: Product[], current: Product | null, ctx: ScreenContext): HTMLElement {
  const title = el("h3", { class: "card-title", text: "Hamper type" });
  if (products.length === 0 || current === null) {
    return card([title, emptyState("No hamper types yet. Add one below.")]);
  }
  const picker = segmented(
    "Hamper type",
    products.map((p) => ({ value: String(p.id), label: `${p.name} · ${rupees(p.price)}` })),
    String(current.id),
    (value) => {
      selectedId = Number(value);
      ctx.reload();
    },
  );
  return card([title, picker]);
}

/** The fixed box cost of the chosen hamper, saved on its own. */
function boxCard(product: Product, ctx: ScreenContext): HTMLElement {
  const input = el("input", {
    class: "field-input",
    type: "number",
    attrs: {
      inputmode: "decimal",
      min: "0",
      step: "any",
      placeholder: "Box cost (₹)",
      "aria-label": "Box cost per hamper",
    },
  });
  input.value = String(product.box_cost ?? 0);
  const status = el("p", { class: "owe-status", attrs: { role: "status" } });
  const saveButton = el("button", { class: "action-btn", type: "button", text: "Save box cost" });

  saveButton.addEventListener("click", async () => {
    saveButton.disabled = true;
    try {
      await setBoxCost(product.id!, Number(input.value));
      notice = `Box cost saved for ${product.name}.`;
      ctx.reload();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Could not save the box cost.";
      saveButton.disabled = false;
    }
  });

  return card([
    el("h3", { class: "card-title", text: `Box for ${product.name}` }),
    el("p", { class: "note", text: "A fixed cost for each hamper's box, added to its cost." }),
    el("div", { class: "form-stack" }, [input, status, saveButton]),
  ]);
}

/** Ingredient lines for the chosen hamper, with add, remove and save. */
async function editorCard(product: Product, names: string[], ctx: ScreenContext): Promise<HTMLElement> {
  const saved = await recipeFor(product.id!);

  const lines: LineFields[] = [];
  const linesBox = el("div", { class: "form-stack" });

  const removeLine = (fields: LineFields): void => {
    const index = lines.indexOf(fields);
    if (index >= 0) lines.splice(index, 1);
    fields.element.remove();
  };

  const addLine = (row?: RecipeRowData): void => {
    const fields: LineFields = lineFields(row, () => removeLine(fields));
    lines.push(fields);
    linesBox.append(fields.element);
  };

  if (saved.length === 0) addLine();
  for (const row of saved) addLine(row);

  const addButton = el("button", { class: "action-btn action-btn-outline", type: "button", text: "Add ingredient" });
  addButton.addEventListener("click", () => addLine());

  const status = el("p", { class: "owe-status", attrs: { role: "status" } });
  const saveButton = el("button", { class: "action-btn", type: "button", text: "Save recipe" });
  saveButton.addEventListener("click", async () => {
    const inputs: RecipeLineInput[] = lines.map((line) => ({
      name: line.nameInput.value,
      quantity: Number(line.quantityInput.value),
      unit: line.unitSelect.value as CountUnit, // the select only offers valid units
    }));
    saveButton.disabled = true;
    try {
      await saveRecipe(product.id!, inputs);
      notice = `Recipe saved for ${product.name}.`;
      ctx.reload();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Could not save the recipe.";
      saveButton.disabled = false;
    }
  });

  const datalist = el(
    "datalist",
    { attrs: { id: "ingredient-names" } },
    names.map((name) => el("option", { attrs: { value: name } })),
  );

  return card([
    el("h3", { class: "card-title", text: `Ingredients for ${product.name}` }),
    el("p", { class: "note", text: "Quantities are for one hamper. Costs come from your purchases." }),
    datalist,
    linesBox,
    addButton,
    status,
    saveButton,
  ]);
}

interface LineFields {
  element: HTMLElement;
  nameInput: HTMLInputElement;
  quantityInput: HTMLInputElement;
  unitSelect: HTMLSelectElement;
}

/** One ingredient row: name, quantity per hamper, its unit and a remove button. */
function lineFields(row: RecipeRowData | undefined, onRemove: () => void): LineFields {
  const nameInput = el("input", {
    class: "field-input line-name",
    attrs: {
      list: "ingredient-names",
      placeholder: "Ingredient, e.g. Almonds",
      "aria-label": "Ingredient name",
      autocomplete: "off",
    },
  });
  nameInput.value = row?.name ?? "";

  const quantityInput = el("input", {
    class: "field-input",
    type: "number",
    attrs: {
      inputmode: "decimal",
      min: "0",
      step: "any",
      placeholder: "Quantity per hamper",
      "aria-label": "Quantity per hamper",
    },
  });
  if (row) quantityInput.value = String(row.quantity);

  const unit = unitSelect<CountUnit>(row?.unit ?? "grams", COUNT_UNITS, "Unit");

  const remove = el("button", { class: "line-remove", type: "button", text: "Remove" });
  remove.addEventListener("click", onRemove);

  const element = el("div", { class: "recipe-line" }, [nameInput, quantityInput, unit, remove]);
  return { element, nameInput, quantityInput, unitSelect: unit };
}

/** Add a hamper type with its selling price. */
function newProductCard(ctx: ScreenContext): HTMLElement {
  const nameInput = el("input", {
    class: "field-input",
    attrs: { placeholder: "Hamper name, e.g. Deluxe hamper", "aria-label": "Hamper name", autocomplete: "off" },
  });
  const priceInput = el("input", {
    class: "field-input",
    type: "number",
    attrs: {
      inputmode: "decimal",
      min: "0",
      step: "any",
      placeholder: "Selling price (₹)",
      "aria-label": "Selling price",
    },
  });
  const status = el("p", { class: "owe-status", attrs: { role: "status" } });
  const addButton = el("button", { class: "action-btn", type: "button", text: "Add hamper type" });

  addButton.addEventListener("click", async () => {
    try {
      selectedId = await addProduct(nameInput.value, Number(priceInput.value));
      notice = "Hamper type added.";
      ctx.reload();
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Could not add the hamper type.";
    }
  });

  return card([
    el("h3", { class: "card-title", text: "New hamper type" }),
    el("div", { class: "form-stack" }, [nameInput, priceInput, status, addButton]),
  ]);
}
