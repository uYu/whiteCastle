import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,mkdtempSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {uniformDecision} from '../scripts/uct-uniform.ts';
import {policyRolloutDecision,rolloutPrefixLogit} from '../scripts/uct-policy-rollout.ts';
import {policyCandidates} from '../scripts/policy-selfplay.ts';
import {newGame,DEFAULT_CONFIG} from '../src/game/engine.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve('outputs/uct-policy-rollout-20261107/core'),available=existsSync(root+'/manifest.json');
const options={skip:!available},key=(x:unknown)=>JSON.stringify(x);
const bytes=available?readFileSync(root+'/after.wasm'):new Uint8Array();
const old=readFileSync('outputs/uct-uniform-20261107/core/after.wasm');
const manifest=JSON.parse(readFileSync('outputs/policy-search-gap-20261106/position-manifest.json','utf8'));
const positions=[1,2,3].map(round=>manifest.probes.find((p:any)=>p.round===round).state as Game);
async function fixed(data:Uint8Array=bytes){let ticks=0;return instantiateCore(data,()=>++ticks*.01);}
test('rollout proposals use the archived setup/first-dice prefix boundary',options,()=>{
 const dir=mkdtempSync(join(tmpdir(),'whitecastle-rollout-boundary-')),binary=join(dir,'boundary');
 const build=spawnSync('clang++',['-std=c++20','-O1',`-DUCT_SOURCE="${root}/uct-policy-rollout.cpp"`,
  'tests/uct-policy-rollout-boundary.cpp','-o',binary],{encoding:'utf8'});
 assert.equal(build.status,0,build.stderr);const run=spawnSync(binary,[],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);
});
test('uniform control preserves the frozen UCT action, visits, reward sums, deadlines and complete trace',options,async()=>{
 for(const state of positions){
  const expected=uniformDecision(await fixed(old),state,800),actual=uniformDecision(await fixed(),state,800);
  assert.deepEqual(actual,expected);
  const arm=policyRolloutDecision(await fixed(),state,{mode:0,total:800});
  for(const [field,value]of Object.entries(expected))assert.deepEqual((arm as any)[field],value,field);
  assert.equal(arm.modelCandidates,0);assert.equal(arm.proposalTransitions,0);
 }
});
test('whole-prefix network logits match the original archived generation 12694 scorer',options,async()=>{
 const modelBytes=readFileSync('outputs/policy-overnight-20261105/checkpoints/generation-12694/after.wasm');
 const state=positions[1],reference=await fixed(modelBytes),core=await fixed();
 const pool=policyCandidates(reference,state,{width:32,count:128,maxNodes:20000,totalMacroBudgetMs:800,salt:731,
  temperature:1,unitRandom:.4});
 const candidates=pool.candidates.filter(c=>c.prefix.length>1).slice(0,12);assert.ok(candidates.length>=4);
 for(const candidate of candidates){
  const logit=rolloutPrefixLogit(core,state,candidate.prefix);
  assert.ok(Math.abs(logit-candidate.logit)<1e-5,`${logit} != ${candidate.logit}`);
 }
});
test('guided rollout uses frozen model probabilities while retaining every legal tree root and terminal-only backups',options,async()=>{
 const core=await fixed(),state=positions[0],before=key(state),d=policyRolloutDecision(core,state,{mode:1,total:5000});
 assert.equal(key(state),before);assert.ok(d.rollouts>0 && d.maxRolloutSteps>20);
 assert.equal(d.modelCandidates,d.policyDecisions*4);assert.ok(d.biasedChoices>0&&d.maxLogitRange>0);
 assert.ok(d.proposalTransitions>0&&d.executedRolloutTransitions>0);
 assert.equal(d.iterations,d.rollouts+d.terminalHits);
 assert.equal(d.rootVisits,d.rootLeafVisits+d.roots.reduce((sum,e)=>sum+e.visits,0));
 assert.deepEqual(d.roots.map(e=>key(e.action)).sort(),core.actions(state).map(key).sort());
 assert.ok(d.roots.every(e=>e.visits>0));assert.ok(d.maxDepth>1);
});
test('guided tree and model choices ignore real hidden card order and future RNG',options,async()=>{
 const state=positions[1],changed=structuredClone(state);
 changed.decks.forEach(d=>d.reverse());changed.rng=(changed.rng^0x1234567)>>>0;
 const a=policyRolloutDecision(await fixed(),state,{mode:1,total:1500});
 const b=policyRolloutDecision(await fixed(),changed,{mode:1,total:1500});
 assert.deepEqual(a,b);assert.ok(a.rollouts>0);
});
test('guided exact terminal tree and linked cached choices preserve the C++ final scoring objective and shared budget',options,async()=>{
 const state=newGame({...DEFAULT_CONFIG,seed:6899,difficulty:'normal'});
 state.phase='resolve';state.round=3;state.turn=5;state.actor=0;state.draftOrder=[];state.order=[0,1];
 state.pending=[{kind:'resource',n:3},{kind:'endTurn'}];
 state.players.forEach((p,i)=>{p.food=p.iron=p.pearl=p.coin=p.seal=p.point=p.influence=0;p.turns=i===0?2:3;
  p.courtiers=[];p.warriors=[];p.gardeners=[];p.lanterns=[];});state.players[0].food=4;
 const core=await fixed(),first=policyRolloutDecision(core,state,{mode:1,total:1000});
 assert.equal(first.exactStop,1);assert.deepEqual(first.action,{type:'resource',resource:'food'});
 const next=core.advance(state,first.action),second=policyRolloutDecision(core,next,{mode:1,total:1000});
 assert.equal(second.cacheHit,1);assert.equal(second.spentBeforeMs,first.spentAfterMs);
 assert.equal(second.policyDecisions,0);assert.ok(second.remainingBeforeMs<=1000-first.spentAfterMs+1e-6);
 let final=next;
 for(let i=0;final.phase!=='over'&&i<20;i++)final=core.advance(final,policyRolloutDecision(core,final,{mode:1,total:1000}).action);
 assert.equal(final.phase,'over');assert.equal(core.scores(final)[0][2],2);
});
