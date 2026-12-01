import { describe, it, expect } from "vitest";
import { balance } from "./money";

describe("balance", () => {
  it("returns total minus advance", () => {
    expect(balance(1500, 500)).toBe(1000);
  });

  it("returns the full total when no advance is paid", () => {
    expect(balance(1500, 0)).toBe(1500);
  });

  it("returns zero when the advance covers the total", () => {
    expect(balance(1500, 1500)).toBe(0);
  });

  it("can go negative when the advance is more than the total", () => {
    expect(balance(1000, 1200)).toBe(-200);
  });
});
