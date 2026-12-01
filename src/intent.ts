// The entry router. It decides whether a typed or spoken entry is an order, a
// payment, a purchase or an expense, and pulls out the fields for that type.
// Pure: no Dexie, no DOM, no network. The keyword rules live in intentRules.ts.

import type { ExpenseCategory } from "./db";
import type { PurchaseUnit } from "./money";
import { findAmount, parseOrder, type ParsedOrder } from "./parse";
import {
  CONNECTOR_WORDS,
  DEFAULT_PAYMENT_MODE,
  EXPENSE_RULES,
  GRAM_WORDS,
  KG_WORDS,
  MODE_RULES,
  PAYMENT_WORDS,
  PIECE_WORDS,
  PURCHASE_WORDS,
  PURCHASE_VERBS,
  containsAnyWord,
} from "./intentRules";

export type EntryType = "order" | "payment" | "purchase" | "expense";

export const ENTRY_TYPES: EntryType[] = ["order", "payment", "purchase", "expense"];

/** The fields for one entry, once its type is known. null means "not found in the text". */
export type Draft =
  | { type: "order"; parsed: ParsedOrder }
  | { type: "payment"; customer: string; amount: number | null; mode: string }
  | { type: "purchase"; item: string; quantity: number | null; unit: PurchaseUnit | null; amount: number | null }
  | { type: "expense"; category: ExpenseCategory; amount: number | null };

/** Either one type was found, or several matched and the user must choose. */
export type Route = { kind: "decided"; type: EntryType } | { kind: "unsure"; matches: EntryType[] };

/**
 * Decide the type. Payment, expense and purchase are checked by their keywords.
 * If exactly one matches, that is the type. If none match, it is an order (the
 * default). If two or more match, the router cannot decide and the user chooses.
 */
export function routeEntry(text: string): Route {
  const matches: EntryType[] = [];
  if (containsAnyWord(text, PAYMENT_WORDS)) matches.push("payment");
  if (expenseCategory(text) !== null) matches.push("expense");
  if (containsAnyWord(text, PURCHASE_WORDS)) matches.push("purchase");

  if (matches.length === 0) return { kind: "decided", type: "order" };
  if (matches.length === 1) return { kind: "decided", type: matches[0] };
  return { kind: "unsure", matches };
}

/** The expense category for the text, or null when no expense word appears. */
export function expenseCategory(text: string): ExpenseCategory | null {
  for (const rule of EXPENSE_RULES) {
    if (containsAnyWord(text, rule.words)) return rule.category;
  }
  return null;
}

/** Read the fields for a given type from the text. Used once the type is known. */
export function draftFor(type: EntryType, text: string): Draft {
  switch (type) {
    case "order":
      return { type: "order", parsed: parseOrder(text) };
    case "payment":
      return {
        type: "payment",
        customer: nameWords(text, [...CONNECTOR_WORDS, ...PAYMENT_WORDS, ...modeWords()]),
        amount: findAmount(text),
        mode: paymentMode(text),
      };
    case "purchase":
      return purchaseDraft(text);
    case "expense":
      return { type: "expense", category: expenseCategory(text) ?? "other", amount: findAmount(text) };
  }
}

/** The labels of the fields still missing, in English. An empty list means it can be saved. */
export function missingFields(draft: Draft): string[] {
  switch (draft.type) {
    case "order":
      return [];
    case "payment":
      return [...(draft.customer ? [] : ["customer"]), ...(draft.amount === null ? ["amount"] : [])];
    case "purchase":
      return [
        ...(draft.item ? [] : ["item"]),
        ...(draft.quantity === null ? ["quantity"] : []),
        ...(draft.unit === null ? ["unit"] : []),
        ...(draft.amount === null ? ["cost"] : []),
      ];
    case "expense":
      return draft.amount === null ? ["amount"] : [];
  }
}

// ---------------------------------------------------------------------------
// Field readers. Each one works on the words of the text, not on positions.
// ---------------------------------------------------------------------------

/** The words that are not noise, joined with spaces. Digits and symbols drop out. */
function nameWords(text: string, noise: readonly string[]): string {
  const drop = new Set(noise.flatMap((word) => word.toLowerCase().split(/\s+/)));
  const words = text.match(/\p{L}[\p{L}'-]*/gu) ?? [];
  return words.filter((word) => !drop.has(word.toLowerCase())).join(" ");
}

function modeWords(): string[] {
  return MODE_RULES.flatMap((rule) => rule.words);
}

/** How the money came in: the first mode word found, else cash. */
function paymentMode(text: string): string {
  for (const rule of MODE_RULES) {
    if (containsAnyWord(text, rule.words)) return rule.mode;
  }
  return DEFAULT_PAYMENT_MODE;
}

// A quantity with a unit: "2 kg", "500 gram", "3 pieces". Longest words first.
const QUANTITY_PATTERN = new RegExp(
  `(\\d+(?:\\.\\d+)?)\\s*(${[...KG_WORDS, ...GRAM_WORDS, ...PIECE_WORDS]
    .sort((a, b) => b.length - a.length)
    .join("|")})(?!\\p{L})`,
  "iu",
);

/**
 * Pull the quantity and unit out of the text. Grams are turned into kilograms,
 * since purchases are stored in kilograms or pieces. Returns the text without the
 * quantity, so the cost and item can be read from what is left.
 */
function findPurchaseQuantity(text: string): { quantity: number; unit: PurchaseUnit; rest: string } | null {
  const match = text.match(QUANTITY_PATTERN);
  if (!match) return null;

  const value = Number(match[1]);
  const word = match[2].toLowerCase();
  const rest = text.replace(match[0], " ");
  if (PIECE_WORDS.includes(word)) return { quantity: value, unit: "pieces", rest };
  if (GRAM_WORDS.includes(word)) return { quantity: value / 1000, unit: "kilograms", rest };
  return { quantity: value, unit: "kilograms", rest };
}

function purchaseDraft(text: string): Draft {
  const found = findPurchaseQuantity(text);
  const rest = found ? found.rest : text;
  return {
    type: "purchase",
    item: nameWords(rest, [...PURCHASE_VERBS, ...PURCHASE_WORDS, ...CONNECTOR_WORDS]),
    quantity: found ? found.quantity : null,
    unit: found ? found.unit : null,
    amount: findAmount(rest),
  };
}
