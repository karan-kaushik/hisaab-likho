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
