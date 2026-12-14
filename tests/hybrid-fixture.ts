import { core, DEFAULT_CONFIG, newGame } from "../scripts/native-runtime.ts";
import type { Save } from "../src/game/types.ts";

// Make a reproducible, pre-engine-setting save without local match archives.
// The C++ core supplies the legal moves and performs every transition.
export function hybridFixture(seed: number): Save {
  const save: Save = {
    version: 1,
    rulesVersion: 2,
    config: {
      ...DEFAULT_CONFIG,
      difficulty: "normal",
      dieSetup: "random-v1",
      seed,
    },
    actions: [],
  };
  let state = newGame(save.config);
  while (state.phase !== "over") {
    if (state.steps >= 1500) throw Error("Unfinished hybrid fixture");
    const action = core.actions(state)[0];
    save.actions.push(action);
    state = core.advance(state, action);
  }
  return save;
}
