// Independent trace/hash and first-divergence checks. No continuation generation or search.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {resolve,join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {offlineValue} from './uct-value-offline.ts';
import {layerBoundary,layerParts,observableState} from './opening-layer-abi.ts';
import type {Game,Action} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/opening-layer-diagnostic-20261115'),sourceRoot='outputs/mcts-optimized-vs-yesterday-20261113-10s/match';
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
for(const f of JSON.parse(read(join(root,'diagnostic-freeze.json'),'utf8')).files)assert.equal(sha(read(f.path)),f.sha256,f.path);
const bank=JSON.parse(read(join(root,'bank.json'),'utf8')),probes=JSON.parse(read(join(root,'probes-summary.json'),'utf8'));assert.equal(probes.status,'complete');assert.equal(bank.invalidCandidates.length,0);
const roots=new Map<string,any>(bank.roots.map((r:any)=>[r.key,r])),diag:any={},ref:any={};
for(const arm of ['new','old']){diag[arm]=await instantiateCore(read(join(root,'cores',arm+'-diagnostic.wasm')));ref[arm]=await instantiateCore(read(join(sourceRoot,'cores',arm+'.wasm')));}
const model=await instantiateCore(read('outputs/value-opening-retrain-20261115-v2/model-core/opening-value.wasm'));
const traces=probes.rawProbes.map((r:any)=>{const p=JSON.parse(gunzipSync(read(join(root,r.file))).toString());assert.equal(p.cutoff.phase,'turn');assert.equal(p.cutoff.round,3);assert.equal(p.cutoff.turn,0);assert.equal(p.cutoff.pending.length,0);assert.equal(p.terminalLabel,null);assert.equal(p.isCompleteGame,false);return p;});
const indexed=new Map<string,any>(traces.map((p:any)=>[`${p.case}/${p.candidate}/${p.policy}/${p.world}`,p]));
const equality=(a:Action,b:Action)=>JSON.stringify(a)===JSON.stringify(b);
const report:any={status:'running',traceCount:traces.length,pairedPolicies:0,initialWorldChecks:0,noDivergence:0,firstDivergences:[],hashesUnchanged:true,newCompleteGames:0,newTrainingRuns:0};
for(const a of traces.filter((p:any)=>p.policy===0)){
 const b=indexed.get(`${a.case}/${a.candidate}/1/${a.world}`);assert.ok(b);assert.deepEqual(observableState(a.sampledRoot),observableState(b.sampledRoot));report.initialWorldChecks++;
 const info=roots.get(a.case),core=diag[info.controller],cpp=ref[info.controller];
 let first=0;while(first<Math.min(a.continuationActions.length,b.continuationActions.length)&&equality(a.continuationActions[first],b.continuationActions[first]))first++;
 report.pairedPolicies++;
 if(first===a.continuationActions.length&&first===b.continuationActions.length){assert.deepEqual(observableState(a.cutoff),observableState(b.cutoff));report.noDivergence++;continue;}
 assert.ok(first<a.continuationActions.length&&first<b.continuationActions.length,'A continuation cannot extend past the shared cutoff');
 let state:Game=a.sampledRoot;for(const action of a.candidatePath)state=cpp.advance(state,action);
 let segment=state,segmentIndex=0;
 for(let j=0;j<first;j++){const next=cpp.advance(state,a.continuationActions[j]);if(segment.phase==='round'||layerBoundary(core,segment,next).complete){segment=next;segmentIndex=j+1;}state=next;}
 assert.notEqual(segment.phase,'round');const fork=state;
 function finish(actions:Action[]){let s=fork,end=first;for(;end<actions.length;end++){s=cpp.advance(s,actions[end]);if(layerBoundary(core,segment,s).complete){end++;break;}}
  assert.ok(layerBoundary(core,segment,s).complete);return {state:s,actions:actions.slice(segmentIndex,end)};}
 const end0=finish(a.continuationActions),end1=finish(b.continuationActions),actor=segment.actor,sign=actor===0?1:-1;
 const h0=layerParts(core,end0.state,actor),h1=layerParts(core,end1.state,actor),v0=offlineValue(model,end0.state).prediction0*sign,v1=offlineValue(model,end1.state).prediction0*sign;
 // Before this first divergence both rollouts have the exact same state, candidate beam and node allowance.
 // Their only intervention is the final ranking of already completed chains.
 assert.ok(h0.hand>=h1.hand-1e-7,'Original finished-chain selector must maximize H in its common pool');
 assert.ok(v1>=v0-1e-4,'Learned finished-chain selector must maximize frozen V in its common pool');
 report.firstDivergences.push({case:a.case,candidate:a.candidate,world:a.world,firstActionIndex:first,segmentIndex,actor,rootActor:info.actor,
  phase:segment.phase,round:segment.round,turn:segment.turn,endPhase0:end0.state.phase,endPhase1:end1.state.phase,
  oldPolicyActions:end0.actions,newPolicyActions:end1.actions,hand0:h0.hand,hand1:h1.hand,newValue0:v0,newValue1:v1,
  handTermsDelta:h0.terms.map((v:number,i:number)=>v-h1.terms[i])});
}
// Check common initial worlds across anchors too, not just across rollout policies.
for(const c of probes.cases)for(let world=1;world<=16;world++){
 const xs=traces.filter((p:any)=>p.case===c.key&&p.world===world);for(const x of xs.slice(1))assert.deepEqual(observableState(x.sampledRoot),observableState(xs[0].sampledRoot));
}
assert.equal(report.traceCount,1600);assert.equal(report.pairedPolicies,800);report.status='passed';
write(join(root,'probe-audit.json'),JSON.stringify(report));console.log(JSON.stringify({...report,firstDivergences:report.firstDivergences.length}));
