import { describe, expect, it } from "vitest";
import { amountInput } from "./money";

describe("amountInput: what an amount box keeps from typing or pasting", () => {
  it("keeps a plain amount as typed", () => {
    expect(amountInput("125.50")).toBe("125.50");
  });
  it("drops letters and words", () => {
    expect(amountInput("Transfer From Checking")).toBe("");
    expect(amountInput("12a3")).toBe("123");
  });
  it("drops dollar signs, commas and spaces", () => {
    expect(amountInput("$1,234.56")).toBe("1234.56");
  });
  it("keeps only the first decimal point", () => {
    expect(amountInput("1.2.3")).toBe("1.23");
  });
  it("keeps at most two digits after the decimal point", () => {
    expect(amountInput("9.999")).toBe("9.99");
  });
  it("allows a leading decimal point", () => {
    expect(amountInput(".5")).toBe(".5");
  });
});
