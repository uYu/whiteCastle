import wasmUrl from "./wasm/white-castle.wasm?url";
import hybridUrl from "./wasm/hybrid.wasm?url";
import hybrid21 from "./wasm/hybrid21.wasm?url";
import hybrid22 from "./wasm/hybrid22.wasm?url";
import { instantiateCore } from "./wasm/bridge.ts";
import type { Game } from "./types.ts";
const urls = { baseline: wasmUrl, hybrid: hybridUrl, hybrid21, hybrid22 };
async function load(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`C++ 核心 HTTP ${response.status}`);
  return instantiateCore(await response.arrayBuffer());
}
const engines = new Map<string, ReturnType<typeof load>>();
self.onmessage = async (event: MessageEvent<{ id: number; game: Game }>) => {
  try {
    const { aiEngine, difficulty } = event.data.game.config;
    const url = difficulty === "easy" ? wasmUrl : urls[aiEngine ?? "baseline"];
    if (!engines.has(url)) engines.set(url, load(url));
    const core = await engines.get(url)!;
    const result = core.choose(event.data.game);
    self.postMessage({ id: event.data.id, ...result });
  } catch (error) {
    self.postMessage({ id: event.data.id, error: String(error) });
  }
};
