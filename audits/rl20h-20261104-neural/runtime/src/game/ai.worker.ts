import wasmUrl from "./wasm/white-castle.wasm?url";
import { instantiateCore } from "./wasm/bridge.ts";
import type { Game } from "./types.ts";
const ready = fetch(wasmUrl).then(async (response) => {
  if (!response.ok) throw Error(`C++ 核心 HTTP ${response.status}`);
  return instantiateCore(await response.arrayBuffer());
});
self.onmessage = async (event: MessageEvent<{ id: number; game: Game }>) => {
  try {
    const core = await ready;
    const result = core.choose(event.data.game);
    self.postMessage({ id: event.data.id, ...result });
  } catch (error) {
    self.postMessage({ id: event.data.id, error: String(error) });
  }
};
