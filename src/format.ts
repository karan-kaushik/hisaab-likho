// Small display helpers. Formatting only — no business logic, no money maths
// (that all lives in money.ts).

/** Rupees with Indian digit grouping, no paise, e.g. 125000 -> "₹1,25,000". */
export function rupees(amount: number): string {
  return "₹" + Math.round(amount).toLocaleString("en-IN");
}

/** Trim a quantity for display: 5 -> "5", 0.5 -> "0.5". */
export function quantity(q: number): string {
  if (Math.abs(q - Math.round(q)) < 1e-9) return String(Math.round(q));
  return String(q);
}

const SHORT_UNITS: Record<string, string> = {
  grams: "g",
  kilograms: "kg",
  pieces: "pcs",
};

/** A quantity with its short unit, e.g. (1.5, "kilograms") -> "1.5 kg". */
export function withUnit(q: number, unit: string): string {
  const rounded = Number(q.toFixed(3));
  return `${quantity(rounded)} ${SHORT_UNITS[unit] ?? unit}`;
}

/** Rupees with paise, e.g. 37.5 -> "₹37.50". Used for unit rates. */
export function rupeesWithPaise(amount: number): string {
  return "₹" + amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * The cost of one counting unit as a readable rate. Grams are shown per kilogram
 * (0.9 per gram -> "₹900.00 per kg"); pieces per piece.
 */
export function costRate(costPerUnit: number, unit: string): string {
  if (unit === "grams") return `${rupeesWithPaise(costPerUnit * 1000)} per kg`;
  return `${rupeesWithPaise(costPerUnit)} per piece`;
}
