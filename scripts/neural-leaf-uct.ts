import assert from 'node:assert/strict';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export function neuralLeafTrace(core:NativeCore,state:Game){
 const r=core.run(state,29).reader;assert.equal(r.n(),1);
 const result={attempted:r.n(),committed:r.n(),discarded:r.n()};
 assert.equal(r.index,r.values.length);assert.equal(result.attempted,result.committed+result.discarded);return result;
}
