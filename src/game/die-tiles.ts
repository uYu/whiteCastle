import type { Color, Effect } from "./types.ts";
import { COLORS, G } from "./data.ts";

export type DieTile = { id: string; color: Color; reward: Effect };
// Base-game component pairs, verified against Workshop 3056172019.
// Each colour has Food, Iron, Mother-of-Pearl, coin and any-Resource backs.
// Promo (Seal/Influence/Point) and Matcha (Chasen) replacements are excluded.
export const DIE_TILES: DieTile[] = COLORS.flatMap((color) =>
  (["food", "iron", "pearl", "coin", "resource"] as const).map((reward) => ({
    id: `${color}-${reward}`,
    color,
    reward: reward === "resource" ? { kind: "resource", n: 1 } : G(reward),
  })),
);

// Opening-data preparation only: the printed order is ◆◆◆, then 1–12.
// C++ remains responsible for every legal action and reward settlement.
export function dealDieTiles(shuffle: <T>(items: T[]) => T[]) {
  for (;;) {
    const pool = shuffle(DIE_TILES);
    const rooms: (DieTile | undefined)[][] = [3, 3, 3, 2, 2].map((n) =>
      Array(n),
    );
    const well: DieTile[] = [];
    shuffle(COLORS).forEach((color, room) => {
      rooms[room][0] = pool.splice(
        pool.findIndex((t) => t.color === color),
        1,
      )[0];
    });
    const vacant: [number, number][] = [
      [3, 0],
      [4, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [3, 1],
      [4, 1],
      [0, 2],
      [1, 2],
      [2, 2],
      [5, 0],
      [5, 1],
    ];
    for (const tile of pool) {
      const slot = vacant.findIndex(([room]) => {
        if (room === 5) return true;
        const filled = rooms[room].filter((t) => t !== undefined);
        return (
          filled.length < rooms[room].length - 1 ||
          filled.some((t) => t.color !== tile.color)
        );
      });
      if (slot < 0) break;
      const [room, row] = vacant.splice(slot, 1)[0];
      if (room === 5) well[row] = tile;
      else rooms[room][row] = tile;
    }
    if (!vacant.length) return { rooms: rooms as DieTile[][], well };
  }
}
