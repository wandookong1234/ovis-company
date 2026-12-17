import { TERMINAL_FONT_MAX, TERMINAL_FONT_MIN } from "./settings.ts";

/** Search whole-pixel sizes using the renderer's actual fit at each size. */
export function fixedGridFontSize(fitsAt: (size: number) => boolean | null): number | null {
  const fitsLimit = fitsAt(TERMINAL_FONT_MAX);
  if (fitsLimit === null) return null;
  if (fitsLimit) return TERMINAL_FONT_MAX;

  let best = TERMINAL_FONT_MIN;
  let low = TERMINAL_FONT_MIN;
  let high = TERMINAL_FONT_MAX - 1;
  while (low <= high) {
    const size = Math.floor((low + high) / 2);
    const fits = fitsAt(size);
    if (fits === null) return null;
    if (fits) {
      best = size;
      low = size + 1;
    } else {
      high = size - 1;
    }
  }
  // Below the readable minimum, the adopted grid can still be panned.
  return best;
}
