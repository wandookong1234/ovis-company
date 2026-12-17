import { expect, it } from "bun:test";

import { fixedGridFontSize } from "./fixedGridFont.ts";

const fit = (width: number, height: number, cols = 80, rows = 24) => fixedGridFontSize((size) =>
  cols * Math.round(size * 0.6) <= width && rows * Math.ceil(size * 1.2) <= height);

it("fills a mirrored pane up to the largest font that fits both dimensions", () => {
  expect(fit(800, 600)).toBe(17);
  expect(fit(1100, 480)).toBe(16);
  expect(fit(1100, 648)).toBe(22);
});

it("fits again when the fixed grid or available area changes", () => {
  expect(fit(960, 576)).toBe(20);
  expect(fit(960, 576, 100, 24)).toBe(15);
  expect(fit(960, 576, 80, 32)).toBe(15);
});

it("honors the readable minimum and a hidden renderer", () => {
  expect(fit(200, 200)).toBe(10);
  expect(fixedGridFontSize(() => null)).toBeNull();
});
