import assert from "node:assert/strict";
import {
  advance,
  DEFAULT_CONFIG,
  legalActions,
  newGame,
  total,
} from "./native-runtime.ts";
import { searchRequest } from "../src/game/search-engines.ts";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { readFileSync } from "node:fs";
const core = await instantiateCore(
  readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url)),
);
import { replay } from "../src/game/storage.ts";
import type { Action, Config } from "../src/game/types.ts";
const count = Number(process.argv[2] ?? "12"),
  difficulty = (process.argv[3] ?? "easy") as Config["difficulty"];
const load = (file: string) => instantiateCore(
  readFileSync(new URL("../src/game/wasm/" + file + ".wasm", import.meta.url)),
);
const advanced = difficulty === "hard" ? {
  speed10: await load("speed10"),
  speed10Draft: await load("speed10-draft"),
} : null;
const started = performance.now();
for (let i = 0; i < count; i++) {
  const config = { ...DEFAULT_CONFIG, seed: 1770 + i, difficulty };
  let s = newGame(config);
  const actions: Action[] = [];
  while (s.phase !== "over") {
    if (actions.length > 1500)
      throw Error(`action chain stuck seed ${config.seed}`);
    const request = searchRequest(s);
    const ai = request.engine === "speed10" || request.engine === "speed10Draft"
      ? advanced![request.engine] : core;
    const a =
      s.phase === "round"
        ? ({ type: "next" } as Action)
        : ai.choose(request.game).action;
    assert.ok(
      legalActions(s).some((x) => JSON.stringify(x) === JSON.stringify(a)),
    );
    actions.push(a);
    const next = core.advance(s, a);
    assert.deepEqual(next, advance(s, a));
    s = next;
    for (const p of s.players) {
      assert.ok(
        p.food >= 0 &&
          p.food <= 7 &&
          p.iron >= 0 &&
          p.iron <= 7 &&
          p.pearl >= 0 &&
          p.pearl <= 7 &&
          p.seal >= 0 &&
          p.seal <= 5 &&
          p.coin >= 0,
      );
      assert.ok(
        p.courtiers.length <= 5 &&
          p.gardeners.length <= 5 &&
          p.warriors.length <= 5,
      );
      assert.equal(new Set(p.gardeners).size, p.gardeners.length);
    }
  }
  assert.equal(s.round, 3);
  assert.equal(s.turn, 6);
  assert.equal(s.players[0].turns, 3);
  assert.equal(s.players[1].turns, 3);
  assert.deepEqual(replay({ version: 1, rulesVersion: 2, config, actions }), s);
  console.log(
    JSON.stringify({
      seed: config.seed,
      difficulty,
      steps: actions.length,
      score: [total(s, 0), total(s, 1)],
      pieces: s.players.map((p) => [
        p.courtiers.length,
        p.gardeners.length,
        p.warriors.length,
      ]),
    }),
  );
}
console.log(
  JSON.stringify({
    complete: count,
    elapsedMs: Math.round(performance.now() - started),
  }),
);
