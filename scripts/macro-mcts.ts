import assert from 'node:assert/strict';
import {decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';

export function macroTrace(core: NativeCore, state: Game) {
  const r = core.run(state,16).reader;
  assert.equal(r.n(),1);
  const prepared=r.n(), complete=r.n(), reveal=r.n(), frontier=r.n();
  const pathActions=r.n(), maxPath=r.n(), traversals=r.n(), traversedActions=r.n();
  const revealStops=r.n(), invalidPaths=r.n();
  const branches=Array.from({length:r.n()},()=>{
    const group=r.n(), visits=r.n(), sum=r.n(), prepared=!!r.n(), boundary=r.n();
    const path=Array.from({length:r.n()},()=>decodeAction(r));
    return {group,visits,sum,prepared,boundary,path};
  });
  assert.equal(r.index,r.values.length);
  assert.equal(prepared,complete+reveal+frontier);
  assert.equal(invalidPaths,0,'Macro prefix must match its public observation');
  return {prepared,complete,reveal,frontier,pathActions,maxPath,traversals,traversedActions,revealStops,invalidPaths,branches};
}
