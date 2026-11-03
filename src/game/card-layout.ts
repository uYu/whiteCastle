import type { Card } from "./types.ts";

// Printed scroll heights, verified against all twelve local diplomat faces.
// These are artwork coordinates, independent of whether an effect is dark.
const DIPLOMAT_ROW_UNITS: Record<string, readonly [number, number]> = {
  d1: [1, 2],
  d2: [1, 2],
  d3: [2, 1],
  d4: [2, 1],
  d5: [1, 2],
  d6: [2, 1],
  d7: [1, 2],
  d8: [1, 2],
  d9: [1, 2],
  d10: [2, 1],
  d11: [1, 2],
  d12: [1, 2],
};

export function cardRowBounds(card: Card, row: number) {
  const units = card.tier === 2 ? DIPLOMAT_ROW_UNITS[card.id] : [1, 1, 1];
  if (!units || !Number.isInteger(row) || row < 0 || row >= units.length)
    throw Error(`缺少卡牌分区：${card.id} / ${row}`);
  return {
    top: (units.slice(0, row).reduce((sum, n) => sum + n, 0) / 3) * 100,
    height: (units[row] / 3) * 100,
  };
}
