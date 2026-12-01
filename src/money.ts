// All money maths lives here as plain, pure functions.
// No framework, no AI, no network — just arithmetic that is easy to test.

/**
 * Balance still owed = total minus the advance already paid.
 *
 * @param total   The full amount for the order.
 * @param advance The amount already paid up front.
 * @returns       The amount still owed (total - advance).
 */
export function balance(total: number, advance: number): number {
  return total - advance;
}
