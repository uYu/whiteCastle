import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {e1Decision,e1Probe} from './e1-value-cutoff.ts';
import {offlineFeatures,offlineValue} from './uct-value-offline.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/value-cutoff-e1-20261115');
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
const report:any={status:'running',replays:[],states:0,inferenceChecks:0,hiddenChecks:0,fixedWorkChecks:0,startedAt:new Date().toISOString()};
const flush=()=>write(join(root,'qualification.json'),JSON.stringify(report,null,2));flush();
try{
 const a0=await instantiateCore(read(join(root,'cores/a0.wasm'))),b0=await instantiateCore(read(join(root,'cores/common.wasm')));
 const oldInference=await instantiateCore(read('outputs/uct-value-offline-20261107/value-core/after.wasm'));
 const samples:Game[]=[];
 for(const id of [1,2,13,14,25,26,37,38,49,50]){
  const path=`outputs/opening-resources-20261114/replays/game-${id}.json`,bytes=read(path),save=JSON.parse(bytes.toString());
  let s=newGame(save.config);let parity=0;
  for(const [step,a] of save.actions.entries()){
   assert.deepEqual(b0.actions(s),a0.actions(s),`legal game${id} step${step}`);
   assert.deepEqual(b0.scores(s),a0.scores(s));
   assert.deepEqual(b0.rewardInteraction(s),a0.rewardInteraction(s));
   const next=a0.advance(s,a);assert.deepEqual(b0.advance(s,a),next,`state/log game${id} step${step}`);
   if(s.pending.length===0&&(s.phase==='turn'||s.phase==='draft')&&(step%7===0||s.turn===0)){
    const features=offlineFeatures(b0,s),values=offlineValue(b0,s),old=offlineValue(oldInference,s);
    assert.deepEqual(features,offlineFeatures(oldInference,s),'frozen feature parity');
    for(const k of ['current','residual','prediction0','prediction1'] as const)assert.ok(Math.abs(values[k]-old[k])<=1e-6,`inference ${k}`);
    assert.equal(values.prediction0,-values.prediction1);report.inferenceChecks++;parity++;
    const hidden=structuredClone(s);hidden.config.seed+=123;hidden.rng^=123456;hidden.log=[];
    for(const deck of Object.values(hidden.decks))deck.reverse();
    assert.deepEqual(offlineFeatures(b0,hidden),features,'hidden-independent features');
    assert.deepEqual(offlineValue(b0,hidden),values,'hidden-independent prediction');report.hiddenChecks++;
    if(samples.length<12)samples.push(structuredClone(s));
   }
   s=next;report.states++;
  }
  assert.equal(s.phase,'over');assert.deepEqual(b0.scores(s),a0.scores(s));
  const terminal=offlineValue(b0,s);assert.equal(terminal.networkCalls,0);assert.equal(terminal.prediction0,terminal.current);
  report.replays.push({id,path,sha256:sha(bytes),actions:save.actions.length,scores:a0.scores(s),inferenceChecks:parity});flush();
 }
 // The same current-rule shell with the historical cutoff before adapter vs B-H.
 // A deterministic injected clock and identical work limit make this a work comparison.
 for(const s of samples){
  const reference=await instantiateCore(read(join(root,'cores/reference.wasm')),()=>0);
  const adapted=await instantiateCore(read(join(root,'cores/common.wasm')),()=>0);
  assert.deepEqual(e1Probe(adapted,s,35,[16,4,2200]),e1Probe(reference,s,35,[16,4,2200]),'pooled planner work equivalence');
  // Tick clocks have identical search calls in both cores, including the common commit guard.
  let ta=0,tb=0;
  const x=await instantiateCore(read(join(root,'cores/common.wasm')),()=>ta+=.1),y=await instantiateCore(read(join(root,'cores/reference.wasm')),()=>tb+=.1);
  const dx=e1Decision(x,s,0,1,0,5000,36),dy=e1Decision(y,s,0,1,0,5000,36);
  assert.deepEqual(dx,dy,'B-H adapter fixed work');assert.ok(dx.iterations>0,'Fixed-work equivalence needs committed simulations');
  const next=a0.advance(s,dx.action);
  const cx=e1Decision(x,next,0,1,dx.spentAfterMs,5000,36),cy=e1Decision(y,next,0,1,dy.spentAfterMs,5000,36);
  assert.deepEqual(cx,cy,'Continuation/cache fixed work');report.fixedWorkChecks++;
  report.committedFixedSimulations=(report.committedFixedSimulations??0)+dx.iterations+cx.iterations;
 }
 // A consumed outer ledger must not refresh after switching acting players or reloading a cache.
 const budgetCore=await instantiateCore(read(join(root,'cores/common.wasm')));
 for(const [i,s] of samples.slice(0,3).entries()){
  const d=e1Decision(budgetCore,s,0,99,4999,5000);assert.equal(d.spentBeforeMs,4999);assert.equal(d.remainingBeforeMs,1);
  assert.ok(d.allocatedMs<=1);assert.ok(d.elapsedMs<50);report.sharedLedgerChecks=(report.sharedLedgerChecks??0)+1;
 }
 const source=read(join(root,'cores/common.cpp'),'utf8');
 assert.ok(source.includes('if(source.phase==Over){n.solved=true;n.exact=terminal(source);}'));
 assert.equal((source.match(/solved=true/g)??[]).length,1,'No neural solve assignment');
 assert.ok(source.includes('if(s.round!=3||s.phase!=Turn||s.turn!=0||!s.pending.empty())'));
 report.terminalAndCutoffSourceChecks=true;
 report.status='passed';report.finishedAt=new Date().toISOString();flush();console.log(JSON.stringify(report));
}catch(e){report.status='failed';report.error=String(e);report.finishedAt=new Date().toISOString();flush();throw e;}
