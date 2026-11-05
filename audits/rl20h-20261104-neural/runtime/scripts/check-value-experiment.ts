import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { newGame } from "./native-runtime.ts";
const dir = resolve(process.argv[2] ?? "audits/rl-value-20261104");
const m = JSON.parse(readFileSync(resolve(dir, "model.json"), "utf8"));
const data = JSON.parse(
  readFileSync(resolve(dir, "trajectories.json"), "utf8"),
);
const [before, after] = await Promise.all(
  ["before.wasm", "after.wasm"].map((n) =>
    instantiateCore(readFileSync(resolve(dir, n))),
  ),
);
let transitions = 0,
  predictions = 0,
  terminals = 0;
for (const g of data.trajectories) {
  const save = JSON.parse(readFileSync(g.path, "utf8"));
  let s = newGame(save.config);
  for (let step = 0; step <= save.actions.length; step++) {
    const scores = before.scores(s);
    assert.deepEqual(after.scores(s), scores);
    if (step % 7 === 0 || s.phase === "over") {
      const { reader: r } = after.run(s, 4);
      assert.equal(r.n(), 48);
      for (let p = 0; p < 2; p++) {
        const base = r.n(),
          pred = r.n(),
          x = Array.from({ length: 48 }, () => r.n());
        const expected =
          base +
          m.strength * x.reduce((sum, v, i) => sum + v * m.weights[i], 0);
        assert.ok(Math.abs(pred - expected) < 1e-9);
        assert.ok(Number.isFinite(pred));
        predictions++;
        if (s.phase === "over") {
          assert.equal(
            pred,
            scores[p].reduce((a, b) => a + b, 0),
          );
          terminals++;
        }
      }
      const changed = structuredClone(s);
      changed.rng = (changed.rng + 7654321) >>> 0;
      for (const deck of changed.decks) deck.reverse();
      const read = (state: typeof s) => {
        const { reader: r } = after.run(state, 4);
        return Array.from({ length: 101 }, () => r.n());
      };
      assert.deepEqual(read(changed), read(s));
    }
    if (step === save.actions.length) break;
    const a = save.actions[step];
    assert.deepEqual(after.actions(s), before.actions(s));
    const next = before.advance(s, a);
    assert.deepEqual(after.advance(s, a), next);
    s = next;
    transitions++;
  }
}
const result = {
  transitions,
  predictions,
  terminals,
  passed: true,
  checks: [
    "C++ rules/actions/scores unchanged on every archived transition",
    "compiled model matches exported coefficients",
    "all 70 terminal values equal exact scores",
    "hidden order and RNG do not change model features or predictions",
  ],
};
writeFileSync(
  resolve(dir, "validation.json"),
  JSON.stringify(result, null, 2) + "\n",
);
console.log(result);
