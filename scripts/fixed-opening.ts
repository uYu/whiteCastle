import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import type {NativeCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {uniformDecision} from './uct-uniform.ts';
import type {Config,Game,Save} from '../src/game/types.ts';

export const openingStateHash=(state:Game)=>createHash('sha256').update(JSON.stringify(state)).digest('hex');
export interface FixedOpening {
 seed:number;
 replay:Save;
 stateHash:string;
 scores:number[][];
 decisions:any[];
 durationMs:number;
 budgetMs:number;
 spentMs:number[];
}

// The same frozen current MCTS selects for both seats. Experimental search is
// used only as a C++ rules referee here, never to select a setup action.
export async function prepareFixedOpening(controlBytes:Uint8Array,candidateBytes:Uint8Array,
 config:Config,budgetMs:number,onDecision?:(decision:any)=>void):Promise<FixedOpening> {
 const [seat0,seat1,referee]=await Promise.all([
  instantiateCore(controlBytes),instantiateCore(controlBytes),instantiateCore(candidateBytes),
 ]);
 const policies=[seat0,seat1];let state=newGame(config);
 const actions:Save['actions']=[],decisions:any[]=[];const spentMs=[0,0],begin=performance.now();
 while(state.phase!=='turn'){
  assert.ok(actions.length<200,'Unexpected setup loop');
  assert.equal(state.round,1);assert.equal(state.turn,0);
  assert.ok(state.phase==='draft'||state.phase==='resolve','Setup must not enter a dice action');
  const actor=state.actor,before=performance.now();
  const result=uniformDecision(policies[actor],state,budgetMs),wallMs=performance.now()-before;
  assert.notEqual(result.action.type,'place');
  const decision={step:actions.length,actor,round:state.round,turn:state.turn,phase:state.phase,
   controller:'fixed-opening',stage:'opening',sourceCore:'old',wallMs,...result};
  const next=referee.advance(state,result.action);
  assert.deepEqual(seat0.advance(state,result.action),next);
  assert.deepEqual(seat1.advance(state,result.action),next);
  actions.push(result.action);decisions.push(decision);spentMs[actor]+=result.elapsedMs;
  state=next;onDecision?.(decision);
  await new Promise<void>(done=>setImmediate(done));
 }
 assert.equal(state.round,1);assert.equal(state.turn,0);assert.equal(state.pending.length,0);
 assert.equal(state.draftOrder.length,0);
 assert.equal(actions.filter(a=>a.type==='draft').length,2);
 const scores=referee.scores(state);assert.deepEqual(seat0.scores(state),scores);
 return {seed:config.seed,replay:{version:1,rulesVersion:2,config,actions},stateHash:openingStateHash(state),
  scores,decisions,durationMs:performance.now()-begin,budgetMs,spentMs};
}

// Replay the fixed prefix through both C++ cores into fresh search instances.
// No setup search tree or elapsed setup budget is carried into the first die.
export function restoreFixedOpening(opening:FixedOpening,control:NativeCore,candidate:NativeCore) {
 let state=newGame(opening.replay.config);
 for(const action of opening.replay.actions){
  const next=control.advance(state,action);assert.deepEqual(candidate.advance(state,action),next);
  state=next;
 }
 assert.equal(state.phase,'turn');assert.equal(state.round,1);assert.equal(state.turn,0);
 assert.equal(state.pending.length,0);assert.equal(openingStateHash(state),opening.stateHash);
 assert.deepEqual(control.scores(state),opening.scores);assert.deepEqual(candidate.scores(state),opening.scores);
 return state;
}
