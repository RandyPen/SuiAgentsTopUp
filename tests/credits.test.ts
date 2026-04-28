import { describe, expect, test } from "bun:test";
import { computeCredits, bigintToSafeNumber } from "../src/lib/credits.ts";

describe("computeCredits", () => {
  test("1 SUI at rate 1000/1e9 = 1000 credits", () => {
    expect(computeCredits("1000000000", "1000", "1000000000")).toBe(1000n);
  });

  test("0.5 SUI at rate 1000/1e9 = 500 credits (floored)", () => {
    expect(computeCredits("500000000", "1000", "1000000000")).toBe(500n);
  });

  test("5 USDC (6 decimals) at rate 100/1e6 = 500 credits", () => {
    expect(computeCredits("5000000", "100", "1000000")).toBe(500n);
  });

  test("rounds toward zero (floor) on fractional", () => {
    // 1 mist at 1000/1e9 = 0.000001 → floor = 0
    expect(computeCredits("1", "1000", "1000000000")).toBe(0n);
  });

  test("handles very large u128 amounts without overflow", () => {
    const huge = (2n ** 100n).toString();
    const out = computeCredits(huge, "1", "1");
    expect(out).toBe(2n ** 100n);
  });

  test("rejects negative amount", () => {
    expect(() => computeCredits("-1", "1", "1")).toThrow();
  });

  test("rejects zero or negative denominator", () => {
    expect(() => computeCredits("1", "1", "0")).toThrow();
    expect(() => computeCredits("1", "1", "-1")).toThrow();
  });
});

describe("bigintToSafeNumber", () => {
  test("converts in-range bigints", () => {
    expect(bigintToSafeNumber(0n)).toBe(0);
    expect(bigintToSafeNumber(1000n)).toBe(1000);
  });

  test("throws on overflow", () => {
    expect(() => bigintToSafeNumber(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow();
  });

  test("throws on negative", () => {
    expect(() => bigintToSafeNumber(-1n)).toThrow();
  });
});
