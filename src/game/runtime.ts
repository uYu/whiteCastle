import wasmUrl from "./wasm/white-castle.wasm?url";
import { instantiateCore } from "./wasm/bridge.ts";
import type { NativeCore } from "./wasm/bridge.ts";
import type { Action, Color, Game, Option } from "./types.ts";
import { placementReason as explainPlacementRejection } from "./engine.ts";
import { formatAction } from "./action-labels.ts";
import { singleRewardSelection } from "./tabletop.ts";
import { setStorageEngine } from "./storage.ts";
export {
  DEFAULT_CONFIG,
  newGame,
  getDie,
  prompt,
  spaceName,
  spaceValue,
  visibleDomain,
} from "./engine.ts";
let core: NativeCore | null = null;
const scoreCache = new WeakMap<Game, number[][]>();
async function loadCore(retry: boolean) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(wasmUrl, {
      signal: controller.signal,
      cache: retry ? "reload" : "default",
    });
    if (!response.ok) throw Error(`C++ 核心加载失败（${response.status}）`);
    return await instantiateCore(await response.arrayBuffer());
  } finally {
    clearTimeout(timeout);
  }
}
export async function initialize() {
  if (typeof WebAssembly === "undefined") throw Error("WebAssembly unavailable");
  core = await loadCore(false).catch(() => loadCore(true));
  setStorageEngine(advance);
}
function native() {
  if (!core) throw Error("C++ / WebAssembly 核心尚未就绪");
  return core;
}
export function advance(s: Game, a: Action) {
  return native().advance(s, a);
}
// UI states are immutable. All board targets share one C++ query per state.
const actionCache = new WeakMap<Game, Action[]>();
export function legalActions(s: Game) {
  let actions = actionCache.get(s);
  if (!actions) {
    actions = native().actions(s);
    actionCache.set(s, actions);
  }
  return actions;
}
export function rewardInteraction(s: Game) {
  const reward = native().rewardInteraction(s);
  if (reward.automatic || s.phase !== "resolve") return reward;
  const automatic = singleRewardSelection(s, legalActions(s));
  return automatic ? { ...reward, automatic, canSkip: false } : reward;
}
export function legalOptions(s: Game): Option[] {
  return legalActions(s).map(action => formatAction(s, action));
}
export function placementReason(s: Game, color: Color, side: "left" | "right", space: string): string | null {
  if (legalActions(s).some(action => action.type === "place" &&
      action.color === color && action.side === side && action.space === space)) return null;
  return explainPlacementRejection(s, color, side, space) ?? "当前不能在此放骰";
}
const labels = [
  "家族分",
  "钱币与印章",
  "剩余资源",
  "岁时影响力",
  "家臣",
  "武士",
  "园丁",
];
export function score(s: Game, index: number): Record<string, number> {
  let v = scoreCache.get(s);
  if (!v) {
    v = native().scores(s);
    scoreCache.set(s, v);
  }
  return Object.fromEntries(labels.map((label, i) => [label, v[index][i]]));
}
export function total(s: Game, index: number) {
  return Object.values(score(s, index)).reduce((a, b) => a + b, 0);
}
export function ranking(s: Game) {
  return [0, 1].sort(
    (a, b) =>
      total(s, b) - total(s, a) || s.order.indexOf(a) - s.order.indexOf(b),
  );
}
