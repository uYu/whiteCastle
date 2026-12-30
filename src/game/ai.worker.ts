import wasmUrl from "./wasm/white-castle.wasm?url";
import speed10 from "./wasm/speed10.wasm?url";
import speed10Draft from "./wasm/speed10-draft.wasm?url";
import { searchRequest } from "./search-engines.ts";
import hybridUrl from "./wasm/hybrid.wasm?url";
import hybrid21 from "./wasm/hybrid21.wasm?url";
import hybrid22 from "./wasm/hybrid22.wasm?url";
import { instantiateCore } from "./wasm/bridge.ts";
import type { Game } from "./types.ts";
const urls = {
  baseline: wasmUrl,
  hybrid: hybridUrl,
  hybrid21,
  hybrid22,
  speed10,
  speed10Draft,
};
async function load(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`C++ 核心 HTTP ${response.status}`);
  return instantiateCore(await response.arrayBuffer());
}
const engines = new Map<string, ReturnType<typeof load>>();
self.onmessage = async (event: MessageEvent<{ id: number; game: Game }>) => {
  try {
    const { engine, game } = searchRequest(event.data.game);
    const url = urls[engine];
    if (!engines.has(url)) engines.set(url, load(url));
    const core = await engines.get(url)!;
    const result = core.choose(game);
    self.postMessage({ id: event.data.id, ...result });
  } catch (error) {
    self.postMessage({ id: event.data.id, error: String(error) });
  }
};
