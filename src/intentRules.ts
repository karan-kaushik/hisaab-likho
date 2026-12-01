// The keyword rules for the entry router (intent.ts). Every list lives here so
// they are easy to change. Words are matched case-insensitively and only as whole
// words, so "paid" does not match "unpaid". Hindi words are typed in Roman letters.

import type { ExpenseCategory } from "./db";

/** Words that mean money came in from a customer. */
export const PAYMENT_WORDS = ["paid", "received", "diye", "mila", "transfer", "UPI", "cash received"];

/** Words that mean stock was bought. Units count too, so "2 kg" is a purchase hint. */
export const PURCHASE_VERBS = ["bought", "purchased", "liya", "kharida"];
export const KG_WORDS = ["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"];
export const GRAM_WORDS = ["gm", "gram", "grams"];
export const PIECE_WORDS = ["piece", "pieces", "pc", "pcs"];
export const PURCHASE_WORDS = [...PURCHASE_VERBS, ...KG_WORDS, ...GRAM_WORDS, ...PIECE_WORDS];

/** Expense rules, checked in order. The first rule with a matching word sets the category. */
export const EXPENSE_RULES: { category: ExpenseCategory; words: string[] }[] = [
  { category: "labor", words: ["labour", "labor", "helper", "mazdoori", "salary"] },
  { category: "delivery", words: ["delivery", "courier", "rickshaw"] },
  { category: "other", words: ["packing", "other expense"] },
];

/** How the money came in. The first rule with a matching word wins; cash is the default. */
export const MODE_RULES: { mode: string; words: string[] }[] = [
  { mode: "upi", words: ["UPI"] },
  { mode: "bank", words: ["bank", "transfer", "neft", "imps"] },
  { mode: "cash", words: ["cash"] },
];
export const DEFAULT_PAYMENT_MODE = "cash";

/** Small words that are not part of a customer or item name. */
export const CONNECTOR_WORDS = ["ji", "ka", "ki", "ke", "ko", "se", "ne", "for", "from", "by", "at", "of", "rs", "rupees"];

/** Escape text so it can sit inside a regular expression as plain text. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A match must not touch another letter on either side. Digits are allowed, so
// "2kg" still matches "kg". Lookarounds with \p{L} also cover Devanagari letters.
const NOT_AFTER_LETTER_BEFORE = "(?<!\\p{L})";
const NOT_BEFORE_LETTER_AFTER = "(?!\\p{L})";

/** True when the text contains any of the phrases as whole words, ignoring case. */
export function containsAnyWord(text: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => {
    const body = phrase.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
    return new RegExp(`${NOT_AFTER_LETTER_BEFORE}${body}${NOT_BEFORE_LETTER_AFTER}`, "iu").test(text);
  });
}
