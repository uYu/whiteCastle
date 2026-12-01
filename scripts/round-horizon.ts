import assert from 'node:assert/strict';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';

export function roundHorizonTrace(core:NativeCore,state:Game) {
 const r=core.run(state,18).reader;assert.equal(r.n(),1);
 const result={endRound:r.n(),cutoffReturns:r.n(),treeCutoffs:r.n(),terminalReturns:r.n(),
  minimumRound:r.n(),maximumRound:r.n(),pendingCutoffs:r.n()};
 assert.equal(r.index,r.values.length);
 assert.equal(result.pendingCutoffs,0,'A horizon must finish all round-end rewards');
 if(result.cutoffReturns){
  assert.ok(result.endRound===1||result.endRound===2);
  assert.equal(result.minimumRound,result.endRound+1);assert.equal(result.maximumRound,result.endRound+1);
 }
 return result;
}
