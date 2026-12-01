import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync, mkdtempSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame, DEFAULT_CONFIG} from '../src/game/engine.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import type {Game, Task} from '../src/game/types.ts';
const root = resolve(process.env.WC_UCT_CORE ?? 'outputs/uct-uniform-20261107/core');
const available = existsSync(join(root, 'manifest.json'));
if (process.env.WC_UCT_CORE) assert.ok(available);
const bytes = available ? readFileSync(join(root, 'after.wasm')) : new Uint8Array();
const options = {skip:!available};
const key = (a: unknown) => JSON.stringify(a);
async function clockCore() { let ticks = 0; return instantiateCore(bytes, () => ++ticks * .01); }
function finalChoice(tasks: Task[]): Game {
  const state = newGame({...DEFAULT_CONFIG, seed:6811, difficulty:'normal'});
  state.phase='resolve'; state.round=3; state.turn=5; state.actor=0; state.draftOrder=[]; state.order=[0,1];
  state.pending=[...tasks,{kind:'endTurn'}];
  state.players.forEach((p,i) => {
    p.food=p.iron=p.pearl=p.coin=p.seal=p.point=p.influence=0;
    p.turns=i===0?2:3; p.courtiers=[]; p.warriors=[]; p.gardeners=[]; p.lanterns=[];
  });
  return state;
}
test('uniform UCT binary contains rules/scoring and no heuristic search dependency', options, () => {
  const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
  const source=readFileSync(join(root,'uct-uniform.cpp'),'utf8');
  const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
  assert.equal(sha(source),manifest.sourceSha256); assert.equal(sha(bytes),manifest.wasmSha256);
  for(const forbidden of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'positionValue(', 'rankNodes(', 'convincinglyWorse('])
    assert.ok(!source.includes(forbidden),forbidden);
  assert.ok(source.includes('PieceList<CourtPiece, 5> court'));
});
test('UCT selection respects actual actor, explores every edge, and never proves sampled chance outcomes', options, () => {
  const dir=mkdtempSync(join(tmpdir(),'whitecastle-uct-test-'));
  const binary=join(dir,'tree-test');
  const build=spawnSync('clang++',['-std=c++20','-O1',`-DUCT_SOURCE="${join(root,'uct-uniform.cpp')}"`,
    'tests/uct-uniform-tree.cpp','-o',binary],{encoding:'utf8'});
  assert.equal(build.status,0,build.stderr);
  const result=spawnSync(binary,[],{encoding:'utf8'}); assert.equal(result.status,0,result.stderr);
});
test('exact small tree agrees with exhaustive C++ terminal minimax, including opponent choices', options, async () => {
  const state=finalChoice([{kind:'resource',n:2},{kind:'actor',player:1},
    {kind:'choice',effects:[{kind:'gain',resource:'point',n:2},{kind:'gain',resource:'point',n:9}]},
    {kind:'actor',player:0}]);
  state.players[0].food=5; state.players[0].iron=6; state.players[0].pearl=2;
  const referee=await instantiateCore(bytes);
  let transitions=0;
  function oracle(s:Game):number {
    if(s.phase==='over') { const scores=referee.scores(s).map(row=>row.reduce((a,b)=>a+b,0));return scores[0]-scores[1]; }
    const values=referee.actions(s).map(action=>{
      const after=referee.advance(s,action);transitions++;
      assert.equal(after.rng,s.rng);assert.deepEqual(after.decks,s.decks);return oracle(after);
    });
    return s.actor===0?Math.max(...values):Math.min(...values);
  }
  const expected=oracle(state);
  const core=await clockCore(), trace=uniformDecision(core,state,5000);
  assert.equal(trace.exactStop,1);assert.ok(trace.maxDepth>=3);
  assert.ok(trace.sameActorEdges>0 && trace.opponentEdges>0);
  assert.equal(oracle(referee.advance(state,trace.action)),expected);
  assert.ok(trace.roots.every(edge=>edge.solved && edge.visits>0));
  for(const edge of trace.roots) assert.equal(edge.exact,oracle(referee.advance(state,edge.action)));
  assert.equal(trace.iterations,trace.rollouts+trace.terminalHits);
  assert.equal(trace.rootVisits,trace.rootLeafVisits+trace.roots.reduce((sum,edge)=>sum+edge.visits,0));
  assert.ok(transitions>20);
});
test('natural opening uses actual terminal rollouts and expands below every legal root', options, async () => {
  const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
  const state:Game=manifest.probes.find((p:any)=>p.round===1).state;
  const core=await clockCore(), snapshot=key(state), trace=uniformDecision(core,state,5000);
  assert.equal(key(state),snapshot);
  assert.deepEqual(trace.roots.map(edge=>key(edge.action)).sort(),core.actions(state).map(key).sort());
  assert.ok(trace.roots.every(edge=>edge.visits>0));assert.ok(trace.maxDepth>1);
  assert.ok(trace.rollouts>0 && trace.maxRolloutSteps>30); assert.ok(trace.opponentEdges>0);
  assert.equal(trace.iterations,trace.rollouts+trace.terminalHits);
  assert.equal(trace.rootVisits,trace.rootLeafVisits+trace.roots.reduce((sum,edge)=>sum+edge.visits,0));
  assert.ok(core.actions(state).some(action=>key(action)===key(trace.action)));
});
test('full tree statistics and decision ignore actual hidden order and future RNG', options, async () => {
  const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
  const state:Game=manifest.probes.find((p:any)=>p.round===2).state, changed=structuredClone(state);
  changed.decks.forEach(deck=>deck.reverse());changed.rng=(changed.rng^0x1234567)>>>0;
  const a=uniformDecision(await clockCore(),state,1500), b=uniformDecision(await clockCore(),changed,1500);
  assert.deepEqual(a,b);assert.ok(a.rollouts>0);
});
test('linked choices reuse visited tree plans and share the remaining action budget', options, async () => {
  const state=finalChoice([{kind:'resource',n:3}]);state.players[0].food=4;
  const core=await clockCore(), first=uniformDecision(core,state,1000);
  const after=core.advance(state,first.action), second=uniformDecision(core,after,1000);
  assert.equal(second.cacheHit,1);assert.equal(second.iterations,0);
  assert.equal(second.spentBeforeMs,first.spentAfterMs);
  assert.ok(second.remainingBeforeMs<=1000-first.spentAfterMs+1e-6);
  const noTime=uniformDecision(await clockCore(),state,0);
  assert.equal(noTime.iterations,0);assert.equal(noTime.fallback,1);
  assert.ok(core.actions(state).some(action=>key(action)===key(noTime.action)));
});
test('seal exchange can unlock payment and stays in the same UCT action budget', options, async () => {
  const state=finalChoice([{kind:'pay',resource:'coin',n:2,effect:{kind:'gain',resource:'point',n:20}}]);
  state.players[0].coin=1;state.players[0].seal=1;
  const core=await clockCore(),first=uniformDecision(core,state,1000);
  assert.equal(first.exactStop,1);
  assert.deepEqual(first.action,{type:'trade',resource:'coin'});
  assert.ok(first.roots.some(edge=>edge.action.type==='trade'&&edge.visits>0));
  const after=core.advance(state,first.action);
  assert.equal(after.actor,state.actor);assert.equal(after.turn,state.turn);assert.equal(after.phase,state.phase);
  assert.deepEqual(after.pending,state.pending);assert.equal(after.players[0].coin,2);assert.equal(after.players[0].seal,0);
  const second=uniformDecision(core,after,1000);
  assert.equal(second.action.type,'pay');assert.equal(second.cacheHit,1);
  assert.equal(second.spentBeforeMs,first.spentAfterMs);
  assert.ok(second.remainingBeforeMs<=first.remainingAfterMs+1e-6);
  const paid=core.advance(after,second.action);
  assert.equal(paid.phase,'over');assert.equal(paid.players[0].point,20);
});
test('exchange before placement preserves Turn and does not restart the action budget', options, async () => {
  const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
  const state:Game=structuredClone(manifest.probes.find((p:any)=>p.round===1).state);
  assert.equal(state.phase,'turn');state.players[state.actor].seal=2;
  const core=await clockCore(),first=uniformDecision(core,state,50);
  const trade=core.actions(state).find(a=>a.type==='trade');assert.ok(trade);
  const after=core.advance(state,trade);
  assert.equal(after.phase,'turn');assert.equal(after.actor,state.actor);assert.equal(after.turn,state.turn);
  const second=uniformDecision(core,after,50);
  assert.equal(second.spentBeforeMs,first.spentAfterMs);
  assert.ok(second.remainingBeforeMs<=first.remainingAfterMs+1e-6);
});
test('actual card reveals stop cached plans and reroot using only the reserved remaining time', options, async () => {
  const state=finalChoice([{kind:'court',gate:false,climb:true},{kind:'resource',n:2}]);
  state.players[0].courtiers=[{floor:1,room:'room0'}];state.players[0].pearl=2;
  // A single light reward resolves immediately, so the climb itself reveals
  // the replacement under both the original and deferred room-refill rules.
  for (const room of state.rooms.filter(room => room.floor === 2))
    room.card.rows = room.card.rows.map((_, index) =>
      index === 0 ? {kind:'gain', resource:'point', n:3} : {kind:'warrior'});
  const core=await clockCore(), first=uniformDecision(core,state,1000);
  assert.equal(first.action.type,'climb');
  const after=core.advance(state,first.action);
  assert.ok(after.decks.some((deck,i)=>deck.length!==state.decks[i].length));
  assert.equal(first.planLength,1);assert.equal(first.exactStop,0);
  assert.ok(first.roots.some(edge=>edge.chance && edge.observations>1));
  const next=uniformDecision(core,after,1000);
  assert.equal(next.cacheHit,0);assert.ok(next.iterations>0 || (next.exactStop && next.reusedVisits>0));
  assert.equal(next.rootVisits,next.rootLeafVisits+next.roots.reduce((sum,edge)=>sum+edge.visits,0));
  assert.equal(next.spentBeforeMs,first.spentAfterMs);
  assert.ok(next.remainingBeforeMs<=1000-first.spentAfterMs+1e-6);
  assert.ok(next.allocatedMs<200,'Post-reveal choice must not receive another whole action budget');
  assert.ok(core.actions(after).some(action=>key(action)===key(next.action)));
});
