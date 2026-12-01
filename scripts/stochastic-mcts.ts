import assert from 'node:assert/strict';
import {decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export function stochasticTrace(core: NativeCore,state: Game) {
  const r=core.run(state,17).reader;assert.equal(r.n(),1);
  const attempts=r.n(),accepted=r.n(),duplicates=r.n(),expanded=r.n(),evaluated=r.n();
  const emitted=r.n(),highWater=r.n(),elapsedMs=r.n();
  const samples=Array.from({length:r.n()},()=>{
    const logMass=r.n(),gumbel=r.n(),novel=!!r.n();
    const path=Array.from({length:r.n()},()=>decodeAction(r));return {logMass,gumbel,novel,path};
  });
  assert.equal(r.index,r.values.length);assert.equal(emitted,samples.length);assert.equal(accepted+duplicates,emitted);
  assert.equal(new Set(samples.map(s=>JSON.stringify(s.path))).size,samples.length);
  assert.equal(accepted,samples.filter(s=>s.novel).length);
  samples.forEach((s,i)=>{assert.ok(s.path.length>0&&Number.isFinite(s.logMass)&&s.logMass<=1e-8&&Number.isFinite(s.gumbel));if(i)assert.ok(s.gumbel<=samples[i-1].gumbel+1e-10);});
  return {attempts,accepted,duplicates,expanded,evaluated,emitted,highWater,elapsedMs,samples};
}
