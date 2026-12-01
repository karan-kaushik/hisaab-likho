// A single basic text parse for now. No AI and no network — just simple
// scanning of the typed or spoken text to pull out three fields:
// a customer name, a quantity, and an amount.

export interface ParsedOrder {
  customer: string;
  quantity: number | null;
  amount: number | null;
}

// Unit words that usually sit right after a quantity, e.g. "2 hampers".
const UNIT_WORDS = "hampers?|boxes?|box|pieces?|pcs?|packs?|units?";

// Markers that usually sit next to an amount, e.g. "rs 1500" or "1500 rupees".
const MONEY_WORDS = "₹|rs\\.?|rupees?";

/** Collect every number in the text as plain numbers (commas stripped). */
function allNumbers(text: string): number[] {
  const matches = text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return matches
    .map((token) => Number(token.replace(/,/g, "")))
    .filter((value) => !Number.isNaN(value));
}

/** The amount: a number next to a money marker, else the largest number. */
export function findAmount(text: string): number | null {
  const after = text.match(new RegExp(`(?:${MONEY_WORDS})\\s*(\\d[\\d,]*(?:\\.\\d+)?)`, "i"));
  if (after) return Number(after[1].replace(/,/g, ""));

  const before = text.match(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:${MONEY_WORDS})`, "i"));
  if (before) return Number(before[1].replace(/,/g, ""));

  const numbers = allNumbers(text);
  if (numbers.length === 0) return null;
  return Math.max(...numbers);
}

/** The quantity: a number right before a unit word like "hamper" or "box". */
function findQuantity(text: string): number | null {
  const match = text.match(new RegExp(`(\\d+)\\s*(?:${UNIT_WORDS})`, "i"));
  return match ? Number(match[1]) : null;
}

/** The customer: the name after "for"/"from", else the first word-like token. */
function findCustomer(text: string): string {
  const introduced = text.match(/\b(?:for|from)\s+([A-Za-z][A-Za-z'.-]*(?:\s+[A-Za-z][A-Za-z'.-]*)?)/);
  if (introduced) return introduced[1].trim();

  const firstWord = text.match(/[A-Za-zऀ-ॿ][A-Za-z'.ऀ-ॿ-]*/);
  return firstWord ? firstWord[0] : "";
}

/** Parse free text into a simple order. Any field may be empty/null. */
export function parseOrder(text: string): ParsedOrder {
  const trimmed = text.trim();
  return {
    customer: findCustomer(trimmed),
    quantity: findQuantity(trimmed),
    amount: findAmount(trimmed),
  };
}
