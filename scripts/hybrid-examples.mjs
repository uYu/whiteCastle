import { Codec, encodeAction } from "../src/game/wasm/bridge.ts";
import { advance, newGame, score, ranking } from "./native-runtime.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const sources = process.argv.slice(2);
assert.ok(sources.length, "Provide at least one match directory");
for (const root of sources) {
  const load = (p) => JSON.parse(readFileSync(root + "/" + p + ".json"));
  const { seeds, games = seeds.length * 2 } = load("protocol");
  assert.ok(games > 0);
  for (let id = 1; id <= games; id++) {
    const save = load("replays/game-" + id),
      g = load("games/game-" + id);
    let s = newGame(save.config),
      j = 0;
    for (const [step, action] of save.actions.entries()) {
      const macro = g.macros[j];
      if (
        macro &&
        s.phase === "turn" &&
        s.turn === macro.turn &&
        s.round === macro.round
      ) {
        const state = new Codec(s).encode();
        const actions = save.actions
          .slice(step, step + macro.calls)
          .flatMap(encodeAction);
        assert.equal(macro.actor, s.actor);
        console.log(
          [
            g.seed,
            Number(s.actor === g.winner),
            state.length,
            ...state,
            macro.calls,
            ...actions,
          ].join(" "),
        );
        j++;
      }
      s = advance(s, action);
    }
    assert.equal(j, 18);
    assert.deepEqual(g.scores, [score(s, 0), score(s, 1)]);
    assert.equal(g.winner, ranking(s)[0]);
  }
}
