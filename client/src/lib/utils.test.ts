import { describe, expect, it } from "vitest";
import { bdt, bdtPaisa, cn, dateText, monthText, toPaisa } from "./utils";

describe("cn", () => {
  it("joins class names", () => {
    expect(cn("a", "b")).toBe("a b");
  });

  it("drops falsy inputs", () => {
    const hidden: string | false = false;
    expect(cn("a", hidden && "b", undefined, null, "")).toBe("a");
  });

  it("resolves tailwind conflicts last-wins", () => {
    expect(cn("px-1", "px-2")).toBe("px-2");
  });
});

describe("bdt", () => {
  it("formats zero for nullish input", () => {
    expect(bdt(null)).toBe("৳ ০");
    expect(bdt(undefined)).toBe("৳ ০");
  });

  it("formats amounts with the taka prefix", () => {
    const out = bdt(1500);
    expect(out.startsWith("৳ ")).toBe(true);
    expect(out).toContain("১,৫০০");
  });

  it("renders zero for non-finite or garbage input instead of NaN", () => {
    expect(bdt(NaN)).toBe(bdt(0));
    expect(bdt("not-a-number")).toBe(bdt(0));
    expect(bdt(Infinity)).toBe(bdt(0));
    expect(bdt("")).toBe(bdt(0));
  });

  it("emits Bengali digits without ASCII digits", () => {
    expect(bdt(123.45).startsWith("৳ ")).toBe(true);
    expect(bdt(123.45)).not.toMatch(/[0-9]/);
    expect(bdt(1500)).not.toMatch(/[0-9]/);
  });
});

describe("toPaisa / bdtPaisa", () => {
  it("accumulates money in integer paisa", () => {
    expect(toPaisa(0.1)).toBe(10);
    expect(toPaisa(0.2)).toBe(20);
    // The 0.1 + 0.2 float noise must not leak into the paisa sum.
    expect(toPaisa(0.1) + toPaisa(0.2)).toBe(30);
    expect(toPaisa("10.50")).toBe(1050);
  });

  it("renders zero for non-finite input", () => {
    expect(toPaisa(NaN)).toBe(0);
    expect(toPaisa(Infinity)).toBe(0);
    expect(toPaisa("garbage")).toBe(0);
    expect(toPaisa(undefined)).toBe(0);
  });

  it("formats paisa as Bengali-digit money", () => {
    expect(bdtPaisa(300).startsWith("৳ ")).toBe(true);
    expect(bdtPaisa(300)).not.toMatch(/[0-9]/);
    expect(bdtPaisa(0)).toBe(bdt(0));
    expect(bdtPaisa(toPaisa(0.1) + toPaisa(0.2))).toBe(bdt(0.3));
  });
});

describe("dateText / monthText", () => {
  it("renders Bengali dates", () => {
    const out = dateText(new Date("2026-01-15T12:00:00Z"));
    expect(typeof out).toBe("string");
    expect(out).toContain("২০২৬");
    expect(monthText("2026-01").length).toBeGreaterThan(0);
  });
});
