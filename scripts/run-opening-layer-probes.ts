import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,renameSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {offlineValue} from './uct-value-offline.ts';
import {layerContinuation,layerParts,observableState} from './opening-layer-abi.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/opening-layer-diagnostic-20261115'),sourceRoot='outputs/mcts-optimized-vs-yesterday-20261113-10s/match';
const bank=JSON.parse(read(join(root,'bank.json'),'utf8')),protocol=JSON.parse(read(join(root,'protocol.json'),'utf8'));assert.equal(bank.status,'prepared');assert.ok(!existsSync(join(root,'probes-started.json')),'Preserve run; no silent retry');
mkdirSync(join(root,'probes'),{recursive:true});write(join(root,'probes-started.json'),JSON.stringify({at:new Date().toISOString(),pid:process.pid}));
const diag:any={},ref:any={};for(const arm of ['new','old']){diag[arm]=await instantiateCore(read(join(root,'cores',arm+'-diagnostic.wasm')));ref[arm]=await instantiateCore(read(join(sourceRoot,'cores',arm+'.wasm')));}
const oldV=await instantiateCore(read('outputs/value-cutoff-e1-20261115/cores/common.wasm')),newV=await instantiateCore(read('outputs/value-opening-retrain-20261115-v2/model-core/opening-value.wasm'));
const status:any={status:'controlled_probes',newCompleteGames:0,newTrainingRuns:0,completedCases:0,completedProbes:0,pairedWorlds:protocol.probes.worlds,startedAt:new Date().toISOString(),pid:process.pid};
const flush=()=>{write(join(root,'status.tmp'),JSON.stringify(status,null,2));renameSync(join(root,'status.tmp'),join(root,'status.json'));};flush();
const result:any={status:'running',cases:[],rawProbes:[],replayChecks:0,repeatedWorkChecks:0,controlledEndpointChecks:0};
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
try{
 for(const c of bank.roots.filter((r:any)=>r.actualResource)){
  const state:Game=JSON.parse(read(join(root,c.rootFile),'utf8')),core=diag[c.controller],replay=ref[c.controller],actor=c.actor,sign=actor===0?1:-1;
  const ids=[...new Set<number>(c.probeAnchors.map((a:any)=>a.index))],runs:any[]=[];
  for(const index of ids){
   const candidate=c.candidates[index];assert.ok(candidate.completeEligible);
   for(const policy of [0,1])for(let world=1;world<=protocol.probes.worlds;world++){
    const probe=layerContinuation(core,state,candidate.path,world,policy);
    if(result.repeatedWorkChecks===0){const repeat=layerContinuation(core,state,candidate.path,world,policy);assert.deepEqual({...repeat,elapsedMs:0},{...probe,elapsedMs:0});result.repeatedWorkChecks++;}
    let replayed=probe.sampledRoot;for(const a of [...candidate.path,...probe.actions]){assert.notEqual(replayed.phase,'over');replayed=replay.advance(replayed,a);result.replayChecks++;}
    assert.deepEqual(observableState(replayed),observableState(probe.cutoff),'Every probe must have a C++ replayable action trace');
    const hand=layerParts(core,probe.cutoff,actor),old=offlineValue(oldV,probe.cutoff),fresh=offlineValue(newV,probe.cutoff);
    assert.ok(old.current*sign===hand.terms[0]);assert.equal(old.current,fresh.current);
    const id=`${c.key}-b${index}-p${policy}-w${world}`,file=`probes/${id}.json.gz`;
    const row={id,case:c.key,candidate:index,policy,world,nodes:probe.nodes,plans:probe.plans,finishedCandidates:probe.finishedCandidates,fallbacks:probe.fallbacks,elapsedMs:probe.elapsedMs,
     raw:hand.terms[0],hand:hand.hand,oldValue:old.prediction0*sign,newValue:fresh.prediction0*sign,handTerms:hand.terms,
     scores:replay.scores(probe.cutoff),file,terminalLabel:null};
    const payload={...row,rootFile:c.rootFile,sampledRoot:probe.sampledRoot,candidatePath:candidate.path,continuationActions:probe.actions,cutoff:probe.cutoff,
     dataRole:'counterfactual_search_diagnostic',isCompleteGame:false,actualGameFinalReturnUsed:false};
    write(join(root,file),gzipSync(JSON.stringify(payload)));runs.push(row);result.rawProbes.push(row);result.controlledEndpointChecks++;status.completedProbes++;
    if(status.completedProbes%32===0){status.current={case:c.key,candidate:index,policy,world};flush();await new Promise<void>(done=>setImmediate(done));}
   }
  }
  // All candidate paths receive exactly the same sampled hidden world for each paired world ID.
  // Compare identities of initial worlds using the stored traces during the independent audit.
  const summaries=ids.flatMap(index=>[0,1].map(policy=>{const rs=runs.filter(r=>r.candidate===index&&r.policy===policy);assert.equal(rs.length,protocol.probes.worlds);
   return {candidate:index,policy,worlds:rs.length,mean:Object.fromEntries(['raw','hand','oldValue','newValue','nodes','plans','finishedCandidates','fallbacks','elapsedMs'].map(k=>[k,mean(rs.map(r=>r[k]))]))};}));
  const comparisons=c.probeAnchors.filter((a:any)=>a.role!=='chosen').map((anchor:any)=>{
   const byPolicy=[0,1].map(policy=>{const deltas=Array.from({length:protocol.probes.worlds},(_,i)=>{
    const chosen=runs.find(r=>r.candidate===c.selectedIndex&&r.policy===policy&&r.world===i+1),other=runs.find(r=>r.candidate===anchor.index&&r.policy===policy&&r.world===i+1);assert.ok(chosen&&other);
    return {world:i+1,hand:chosen.hand-other.hand,oldValue:chosen.oldValue-other.oldValue,newValue:chosen.newValue-other.newValue,raw:chosen.raw-other.raw};});
    return {policy,mean:Object.fromEntries(['hand','oldValue','newValue','raw'].map(k=>[k,mean(deltas.map((d:any)=>d[k]))])),pairedWorldDeltas:deltas};});
   return {role:anchor.role,index:anchor.index,byPolicy};
  });
  result.cases.push({key:c.key,game:c.game,seed:c.seed,actor:c.actor,controller:c.controller,chosen:c.selectedIndex,summaries,comparisons});status.completedCases++;
  write(join(root,'probes-summary.json'),JSON.stringify(result));flush();console.log(JSON.stringify({completedCase:c.key,cases:status.completedCases,probes:status.completedProbes}));
 }
 assert.equal(result.cases.length,19);result.status='complete';status.status='probes_complete';status.finishedAt=new Date().toISOString();delete status.current;flush();write(join(root,'probes-summary.json'),JSON.stringify(result));
 console.log(JSON.stringify({status:result.status,cases:result.cases.length,probes:result.rawProbes.length,replayChecks:result.replayChecks}));
}catch(e){status.status='probe_failed';status.error=String(e).slice(0,700);flush();result.status='failed';result.error=status.error;write(join(root,'probes-summary.json'),JSON.stringify(result));throw e;}
