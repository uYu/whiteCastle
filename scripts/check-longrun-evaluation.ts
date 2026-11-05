import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "./native-runtime.ts";
const dir = resolve(process.argv[2]),
  summary = JSON.parse(readFileSync(resolve(dir, "summary.json"), "utf8"));
const cores = await Promise.all(
  ["before.wasm", "after.wasm"].map((f) =>
    instantiateCore(readFileSync(resolve(dir, f))),
  ),
);
const labels = [
  "家族分",
  "钱币与印章",
  "剩余资源",
  "岁时影响力",
  "家臣",
  "武士",
  "园丁",
];
let transitions = 0;
assert.equal(summary.completed, summary.plannedGames);
assert.equal(summary.samples.length, summary.plannedGames);
for (const game of summary.games) {
  const save = JSON.parse(readFileSync(resolve(dir, game.replay), "utf8"));
  let state = newGame(save.config);
  for (const a of save.actions) {
    const next = cores[0].advance(state, a);
    assert.deepEqual(cores[1].advance(state, a), next);
    state = next;
    transitions++;
  }
  assert.equal(state.phase, "over");
  const score = cores[0].scores(state);
  assert.deepEqual(cores[1].scores(state), score);
  assert.deepEqual(
    score.map((v) => v.reduce((a, b) => a + b, 0)),
    game.scores,
  );
  assert.deepEqual(
    score.map((v) => Object.fromEntries(labels.map((l, i) => [l, v[i]]))),
    game.breakdown,
  );
  assert.equal(game.macros.length, 18);
}
writeFileSync(
  resolve(dir, "validation.json"),
  JSON.stringify(
    {
      passed: true,
      games: summary.completed,
      transitions,
      scoreComponents: 7,
      referee: "two frozen C++ cores",
    },
    null,
    2,
  ) + "\n",
);
console.log({ games: summary.completed, transitions, passed: true });
