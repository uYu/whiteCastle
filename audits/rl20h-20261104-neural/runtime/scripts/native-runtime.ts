// Node-side entry point for tests, replays and benchmarks. TypeScript prepares
// the initial data fixture; every legal action, transition and score is C++.
import { readFileSync } from "node:fs";
import { instantiateCore } from "../src/game/wasm/bridge.ts";
import { setStorageEngine } from "../src/game/storage.ts";
import { formatAction } from "../src/game/action-labels.ts";
import type { Action, Game, Option } from "../src/game/types.ts";
export {
  DEFAULT_CONFIG, newGame, getDie, placementReason, prompt,
  spaceName, spaceValue, visibleDomain,
} from "../src/game/engine.ts";

export const core = await instantiateCore(
  readFileSync(new URL("../src/game/wasm/white-castle.wasm", import.meta.url)),
);
export const advance = (state: Game, action: Action) => core.advance(state, action);
export const legalActions = (state: Game) => core.actions(state);
setStorageEngine(advance);
const labels = ["家族分", "钱币与印章", "剩余资源", "岁时影响力", "家臣", "武士", "园丁"];
export function score(state: Game, player: number): Record<string, number> {
  const values = core.scores(state)[player];
  return Object.fromEntries(labels.map((label, i) => [label, values[i]]));
}
export function total(state: Game, player: number) {
  return core.scores(state)[player].reduce((sum, value) => sum + value, 0);
}
export function ranking(state: Game) {
  const sums = core.scores(state).map(values => values.reduce((sum, value) => sum + value, 0));
  return [0, 1].sort((a, b) => sums[b] - sums[a] || state.order.indexOf(a) - state.order.indexOf(b));
}
// Interaction tests use the same presentation-only formatter as the UI.
export function legalOptions(state: Game): Option[] {
  return legalActions(state).map(action => formatAction(state, action));
}
