import wasmUrl from "./wasm/white-castle.wasm?url";
import { instantiateCore } from "./wasm/bridge.ts";
import type { NativeCore } from "./wasm/bridge.ts";
import type { Action, Game, Option } from "./types.ts";
import { legalOptions as referenceLabels } from "./engine.ts";
import { setStorageEngine } from "./storage.ts";
export {
  DEFAULT_CONFIG,
  newGame,
  getDie,
  placementReason,
  prompt,
  spaceName,
  spaceValue,
  visibleDomain,
} from "./engine.ts";
let core: NativeCore | null = null;
const scoreCache = new WeakMap<Game, number[][]>();
export async function initialize() {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw Error(`C++ 核心加载失败（${response.status}）`);
  core = await instantiateCore(await response.arrayBuffer());
  setStorageEngine(advance);
}
function native() {
  if (!core) throw Error("C++ / WebAssembly 核心尚未就绪");
  return core;
}
export function advance(s: Game, a: Action) {
  return native().advance(s, a);
}
export function legalActions(s: Game) {
  return native().actions(s);
}
export function legalOptions(s: Game): Option[] {
  const allowed = new Set(legalActions(s).map((a) => JSON.stringify(a)));
  return referenceLabels(s).filter((o) =>
    allowed.has(JSON.stringify(o.action)),
  );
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
