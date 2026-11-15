import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DIE_TILES, dealDieTiles } from "../src/game/die-tiles.ts";
import {
  newGame,
  DEFAULT_CONFIG,
  advance,
  legalActions,
} from "../scripts/native-runtime.ts";
import { replay } from "../src/game/storage.ts";
import type { Action } from "../src/game/types.ts";

const config = { ...DEFAULT_CONFIG, dieSetup: "random-v1" as const };
const key = (e: (typeof DIE_TILES)[number]["reward"]) =>
  e.kind === "gain" ? e.resource : e.kind;

test("the 15 base-game tile pairs match independently recorded physical component faces", () => {
  const source = JSON.parse(
    readFileSync(
      new URL("./fixtures/base-die-tiles.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(source.tiles.length, 15);
  assert.deepEqual(
    DIE_TILES.map((t) => `${t.color}-${key(t.reward)}`).sort(),
    source.tiles
      .map((t: { color: string; reward: string }) => `${t.color}-${t.reward}`)
      .sort(),
  );
});

test("numbered dealing partitions every physical tile exactly once and respects room colour constraints", () => {
  for (let seed = 0; seed < 256; seed++) {
    let n = seed;
    const shuffle = <T>(items: T[]) => {
      const a = items.slice();
      for (let i = a.length - 1; i > 0; i--) {
        n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
        const j = Math.floor((n / 4294967296) * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const { rooms, well } = dealDieTiles(shuffle);
    const used = [...rooms.flat(), ...well];
    assert.equal(used.length, 15);
    assert.equal(new Set(used.map((t) => t.id)).size, 15);
    assert.deepEqual(
      used.map((t) => t.id).sort(),
      DIE_TILES.map((t) => t.id).sort(),
    );
    assert.deepEqual(
      rooms.map((r) => r.length),
      [3, 3, 3, 2, 2],
    );
    assert.ok(rooms.every((r) => new Set(r.map((t) => t.color)).size >= 2));
    assert.equal(new Set(rooms.slice(0, 3).map((r) => r[0].color)).size, 3);
    assert.equal(well.length, 2);
  }
});

test("new seeded setups reproduce exactly while the Well varies across openings", () => {
  const pairs = new Set<string>();
  const rewards = new Set<string>();
  for (let seed = 0; seed < 128; seed++) {
    const game = newGame({ ...config, seed });
    assert.deepEqual(game, newGame({ ...config, seed }));
    pairs.add(game.well.map(key).join("/"));
    game.well.forEach((e) => rewards.add(key(e)));
  }
  assert.ok(pairs.size >= 20);
  assert.deepEqual([...rewards].sort(), [
    "coin",
    "food",
    "iron",
    "pearl",
    "resource",
  ]);
});

test("both old and random Well layouts preserve C++ action-log replay", () => {
  for (const setup of [undefined, "random-v1"] as const) {
    const gameConfig = {
      ...DEFAULT_CONFIG,
      seed: 1761,
      ...(setup ? { dieSetup: setup } : {}),
    };
    let game = newGame(gameConfig);
    const actions: Action[] = [];
    for (let i = 0; i < 24; i++) {
      const action =
        legalActions(game).find((a) => a.type === "stop") ??
        legalActions(game)[0];
      actions.push(action);
      game = advance(game, action);
    }
    assert.deepEqual(
      replay({ version: 1, rulesVersion: 2, config: gameConfig, actions }),
      game,
    );
  }
});

test("C++ settles both copies when two distinct Well tiles share a reward", () => {
  const seed = Array.from({ length: 128 }, (_, i) => i).find((seed) => {
    const well = newGame({ ...config, seed }).well;
    return well.every((e) => key(e) === "iron");
  });
  assert.notEqual(seed, undefined);
  let game = newGame({ ...config, seed: seed!, confirmRewardsAfterStep: 0 });
  game.phase = "turn";
  game.pending = [];
  game.draftOrder = [];
  game.actor = 0;
  const place = legalActions(game).find(
    (a) => a.type === "place" && a.space === "well" && a.side === "right",
  )!;
  assert.ok(place);
  game = advance(game, place);
  for (let i = 0; i < 12 && game.phase === "resolve" && game.actor === 0; i++) {
    const action =
      legalActions(game).find((a) => a.type === "choose") ??
      legalActions(game).find((a) => a.type === "pay");
    assert.ok(action);
    game = advance(game, action);
  }
  assert.equal(game.players[0].iron, 2);
  assert.equal(game.players[0].seal, 1);
});
