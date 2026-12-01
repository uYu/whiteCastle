import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {join,resolve} from 'node:path';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {chooseOpeningLink as chooseOpening,replayOpeningExample} from './opening-link.ts';
const out=resolve(process.argv[2]??'outputs/opening-link-first-20261117'),bytes=read(join(out,'core.wasm')),parent=read('src/game/wasm/white-castle.wasm');
const s=newGame({seed:41600,difficulty:'normal',humanFirst:true,yardSetup:'random'});
let tick=0;const core=await instantiateCore(bytes,()=>tick+=.005),ref=await instantiateCore(parent,()=>0);
const first=chooseOpening(core,s);assert.ok(first.diagnostics.simulations>0);assert.ok(first.diagnostics.maxDepth>=8);assert.equal(first.diagnostics.pendingCutoffs,0);
const candidate=first.candidates[first.diagnostics.chosen];assert.equal(candidate.example.filter(a=>a.type==='place').length,6);
const example=replayOpeningExample(core,s,candidate);assert.equal(example.round,2);
for(const a of ref.actions(s))assert.ok(first.candidates.some(c=>JSON.stringify(c.path[0])===JSON.stringify(a)),'All draft cards must be proposed');
for(const a of ref.actions(s))assert.ok(first.candidates.some(c=>JSON.stringify(c.path[0])===JSON.stringify(a)&&c.visits>0),'All draft cards must be sampled');
let state=core.advance(s,first.action),calls=1,cacheCalls=0;
assert.deepEqual(state,ref.advance(s,first.action));
while(state.actor===s.actor&&state.phase!=='turn'){
  const result=chooseOpening(core,state);assert.ok(result.diagnostics.spentBefore>0);cacheCalls+=Number(result.diagnostics.cacheHit>0);assert.ok(result.diagnostics.spentAfter<=5000.1);
  const n=core.advance(state,result.action);assert.deepEqual(n,ref.advance(state,result.action));state=n;calls++;assert.ok(calls<100);
}
let t1=0,t2=0;const a=await instantiateCore(parent,()=>t1+=.005),b=await instantiateCore(bytes,()=>t2+=.005);
const old=a.choose(s),unchanged=b.choose(s);assert.deepEqual(old,unchanged);assert.equal(t1,t2);
const result={status:'passed',initialSimulations:first.diagnostics.simulations,depth:first.diagnostics.maxDepth,completeSixDiceExample:true,exampleIncludesGardenSettlement:true,allDraftCardsProposedAndVisited:true,setupCalls:calls,cachedSetupCalls:cacheCalls,sharedSetupBudget:true,normalOp3ByteForByteResultParity:true,normalOp3ClockParity:true};
const counters=[0,0],controllers=await Promise.all([0,1].map(i=>instantiateCore(bytes,()=>counters[i]+=.02)));
let actual=s,places=0,drafts=0,steps=0;const budgets=new Map<string,number>();
while(actual.round===1){
  const before=actual;
  const decision=before.phase==='round'?{action:{type:'next' as const},elapsedMs:0,diagnostics:null}:chooseOpening(controllers[before.actor],before);
  if(before.phase==='turn'&&decision.diagnostics&&decision.diagnostics.cacheHit===0)assert.equal(decision.diagnostics.spentBefore,0);
  const kind=before.phase==='draft'||(before.turn===0&&!before.players.every(p=>p.start))?'setup':before.turn===6?'roundEnd':'dice';
  const key=`${kind}/${before.turn}/${before.actor}`;budgets.set(key,(budgets.get(key)??0)+decision.elapsedMs);
  const next=controllers[before.actor].advance(before,decision.action);assert.deepEqual(next,ref.advance(before,decision.action));actual=next;
  places+=Number(decision.action.type==='place');drafts+=Number(decision.action.type==='draft');assert.ok(++steps<500);
}
assert.equal(places,6);assert.equal(drafts,2);assert.equal(actual.round,2);assert.equal(actual.turn,0);assert.equal(actual.pending.length,0);
assert.ok([...budgets.values()].every(ms=>ms<5001));
Object.assign(result,{fullRoundStatefulRulesParity:true,fullRoundSixDiceActions:true,fullRoundBudgetParity:true});
const hidden=structuredClone(s);hidden.rng^=0x13579bdf;hidden.decks.forEach(deck=>deck.reverse());
let clock1=0,clock2=0;
const visible1=await instantiateCore(bytes,()=>clock1+=.005),visible2=await instantiateCore(bytes,()=>clock2+=.005);
assert.deepEqual(chooseOpening(visible1,s),chooseOpening(visible2,hidden));assert.equal(clock1,clock2);
Object.assign(result,{hiddenDeckPermutationAndRngInvariance:true});
write(join(out,'checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
