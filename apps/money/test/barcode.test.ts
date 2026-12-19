import { describe, expect, it } from "vitest";
import { scalableSvg } from "../src/bills/barcode.ts";

describe("scalableSvg", () => {
  it("replaces a fixed size with a viewBox", () => {
    const svg = scalableSvg('<svg xmlns="http://www.w3.org/2000/svg" width="226" height="61"><path d="M0 0h1v1H0z"/></svg>');
    expect(svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 226 61" shape-rendering="crispEdges" preserveAspectRatio="xMidYMid meet"><path d="M0 0h1v1H0z"/></svg>');
  });

  it("keeps an existing viewBox", () => {
    expect(scalableSvg('<svg viewBox="0 0 10 5" width="10" height="5"></svg>')).toBe(
      '<svg viewBox="0 0 10 5" shape-rendering="crispEdges" preserveAspectRatio="xMidYMid meet"></svg>');
  });
});
