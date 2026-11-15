import assert from 'node:assert/strict';
import {CAP, Codec, Reader, decodeAction} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import type {Game} from '../src/game/types.ts';
export function uniformDecision(core: NativeCore, state: Game, total = 5000) {
  const input = new Codec(state).encode(); input.push(total);
  assert.ok(input.length <= CAP);
  new Float64Array(core.exports.memory.buffer, core.exports.input_ptr(), input.length).set(input);
  const size = core.exports.run(13, input.length, 1);
  assert.ok(size > 0 && size <= CAP, `UCT rejected input: ${size}`);
  const r = new Reader(new Float64Array(core.exports.memory.buffer, core.exports.output_ptr(), size).slice());
  assert.equal(r.n(), 2);
  const action = decodeAction(r), nodes = r.n(), elapsedMs = r.n();
  const remainingBeforeMs = r.n(), allocatedMs = r.n(), remainingAfterMs = r.n();
  const spentBeforeMs = r.n(), spentAfterMs = r.n();
  const iterations = r.n(), rollouts = r.n(), terminalHits = r.n(), incomplete = r.n();
  const maxDepth = r.n(), newNodes = r.n(), reusedVisits = r.n(), cacheHit = r.n();
  const fallback = r.n(), exactStop = r.n(), planLength = r.n();
  const sameActorEdges = r.n(), opponentEdges = r.n(), chanceEdges = r.n();
  const rolloutSteps = r.n(), maxRolloutSteps = r.n(), treeNodes = r.n(), rootVisits = r.n(), rootLeafVisits = r.n();
  const roots = Array.from({length:r.n()}, () => ({action:decodeAction(r), visits:r.n(), sum:r.n(),
    chance:r.n(), observations:r.n(), solved:r.n(), exact:r.n()}));
  assert.equal(r.index, r.values.length);
  return {action,nodes,elapsedMs,remainingBeforeMs,allocatedMs,remainingAfterMs,spentBeforeMs,spentAfterMs,
    iterations,rollouts,terminalHits,incomplete,maxDepth,newNodes,reusedVisits,cacheHit,fallback,exactStop,planLength,
    sameActorEdges,opponentEdges,chanceEdges,rolloutSteps,maxRolloutSteps,treeNodes,rootVisits,rootLeafVisits,roots};
}
