import assert from "node:assert/strict";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame, core as referee } from "./native-runtime.ts";
import type { Game, Save } from "../src/game/types.ts";
const dir = resolve(process.argv[2] ?? "audits/rl-value-20261104");
const core = await instantiateCore(readFileSync(resolve(dir, "extract.wasm")));
const roots = [
  "audits/selfplay-normal-20000-0ae1bd21816d/replays",
  "audits/selfplay-normal-33000-1ba82d982885/replays",
];
const trajectories: any[] = [];
let checked = 0,
  hiddenChecks = 0;
function features(s: Game) {
  const { reader: r } = core.run(s, 4);
  assert.equal(r.n(), 48);
  const b: number[] = [],
    f: number[][] = [];
  for (let p = 0; p < 2; p++) {
    b.push(r.n());
    assert.equal(r.n(), b[p]);
    f.push(Array.from({ length: 48 }, () => r.n()));
  }
  return { base: b[0] - b[1], x: f[0].map((v, i) => v - f[1][i]) };
}
for (const root of roots)
  for (const name of readdirSync(root)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    const path = resolve(root, name),
      bytes = readFileSync(path),
      save: Save = JSON.parse(bytes.toString());
    assert.equal(save.rulesVersion, 2);
    let s = newGame(save.config),
      started = false,
      priorCompleted = 0;
    const states: any[] = [];
    for (const [step, a] of save.actions.entries()) {
      if (s.phase === "turn") started = true;
      if (started) {
        const f = features(s);
        const completed = (s.round - 1) * 6 + s.turn;
        states.push({
          ...f,
          step,
          macro: `${s.round}/${s.turn}`,
          boundary: completed > priorCompleted,
        });
        priorCompleted = completed;
        if (hiddenChecks < 20 && s.phase === "turn") {
          const changed = structuredClone(s);
          changed.rng = (changed.rng + 1234567) >>> 0;
          // Reverse hidden card order; the public feature values must remain identical.
          for (const deck of changed.decks) deck.reverse();
          assert.deepEqual(features(changed), f);
          hiddenChecks++;
        }
      }
      const next = referee.advance(s, a);
      assert.deepEqual(core.advance(s, a), next);
      s = next;
      checked++;
    }
    assert.equal(s.phase, "over");
    const scores = referee.scores(s);
    assert.deepEqual(core.scores(s), scores);
    const z =
      scores[0].reduce((a, b) => a + b, 0) -
      scores[1].reduce((a, b) => a + b, 0);
    const f = features(s);
    assert.ok(f.x.every((v) => v === 0));
    assert.equal(f.base, z);
    const completed = (s.round - 1) * 6 + s.turn;
    states.push({
      ...f,
      step: save.actions.length,
      macro: "terminal",
      boundary: completed > priorCompleted,
    });
    assert.equal(
      states.filter((row) => row.boundary).length,
      18,
      "one trace decay per completed dice action",
    );
    trajectories.push({
      seed: save.config.seed,
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      z,
      states,
    });
  }
writeFileSync(
  resolve(dir, "trajectories.json"),
  JSON.stringify({
    features: 48,
    checkedTransitions: checked,
    hiddenChecks,
    trajectories,
  }),
);
console.log(
  JSON.stringify({
    games: trajectories.length,
    states: trajectories.reduce((n, g) => n + g.states.length, 0),
    checkedTransitions: checked,
    hiddenChecks,
  }),
);
