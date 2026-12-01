import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {playPolicyGame} from './policy-selfplay.ts';
import {pairedDecision} from './policy-search-paired.ts';

const root=resolve(process.argv[2]),mode=Number(process.argv[3]),worker=Number(process.argv[4]??0),workers=Number(process.argv[5]??1);
assert.ok(mode===0||mode===1);assert.ok(worker>=0&&worker<workers);
const arm=mode?'policy-extra':'heuristic-extra',out=resolve(root,arm);mkdirSync(out,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
const candidatePath=resolve(root,'core/after.wasm'),baselinePath=resolve(root,'frozen/strongest-legacy.wasm');
const candidateBytes=readFileSync(candidatePath),baselineBytes=readFileSync(baselinePath),candidateHash=sha(candidateBytes),baselineHash=sha(baselineBytes);
const build=JSON.parse(readFileSync(resolve(root,'core/manifest.json')));
assert.equal(candidateHash,build.wasmSha256);assert.equal(baselineHash,'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
const modelHash=build.policyModelSha256??build.modelSha256;
assert.equal(modelHash,'6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30');
const protocol={arm,mode,candidatePath,baselinePath,candidateHash,baselineHash,modelSha256:modelHash,
 seedStart:6500000,uniqueOpenings:5,games:10,swappedSeats:true,completeDiceActionBudgetMs:5000,
 candidateWidth:128,poolCount:256,extrasPerRoot:1,
 selection:'One common heuristic baseline per legal root; same extra quota selected by original order or frozen model score',
 comparison:'Common hidden worlds, complete active-candidate batches only, raw terminal margin, paired elimination',
 budget:'First search reserves time for linked reveal choices; subsequent calls share remaining complete-action allowance',
 fallback:'Identical generic heuristic fallback in both modes; no policy-based zero-budget decision',
 startedAt:new Date().toISOString()};
writeFileSync(resolve(out,`protocol-worker-${worker}.json`),JSON.stringify(protocol,null,2)+'\n');
const results=[],labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
for(let pair=0;pair<5;pair++)for(let candidateSeat=0;candidateSeat<2;candidateSeat++){
 if((pair*2+candidateSeat)%workers!==worker)continue;
 const seed=6500000+pair,tag=`game-${seed}-candidate-seat-${candidateSeat}`,resultPath=resolve(out,tag+'.json');
 if(existsSync(resultPath)){
   const saved=JSON.parse(readFileSync(resultPath));assert.equal(saved.candidateHash,candidateHash);assert.equal(saved.baselineHash,baselineHash);
   assert.equal(saved.arm,arm);assert.equal(saved.mode,mode);assert.equal(saved.seed,seed);assert.equal(saved.candidateSeat,candidateSeat);
   assert.equal(saved.modelSha256,modelHash);
   assert.equal(saved.replay,tag+'.replay.json');assert.equal(saved.data,tag+'.data.json.gz');
   assert.equal(sha(readFileSync(resolve(out,saved.replay))),saved.replaySha256);
   assert.equal(sha(readFileSync(resolve(out,saved.data))),saved.dataSha256);
   results.push(saved);console.log(JSON.stringify({resumed:true,arm,seed,candidateSeat}));continue;
 }
 const [candidate,baseline,referee]=await Promise.all([instantiateCore(candidateBytes),instantiateCore(baselineBytes),instantiateCore(baselineBytes)]);
 const decisions=[];
 const kernel={actions:s=>referee.actions(s),scores:s=>referee.scores(s),advance:(s,a)=>{
   const n=referee.advance(s,a);assert.deepEqual(candidate.advance(s,a),n);return n;
 },propose:(s,o)=>{
   const own=s.actor===candidateSeat,start=performance.now();
   const d=own?pairedDecision(candidate,s,{total:o.totalMacroBudgetMs,mode,width:128,count:256,extrasPerRoot:1}):baseline.choose(s);
   const wallMs=performance.now()-start;
   decisions.push({step:s.steps,actor:s.actor,phase:s.phase,round:s.round,turn:s.turn,controller:own?arm:'legacy-1041',wallMs,...d});
   console.log(JSON.stringify({arm,worker,seed,candidateSeat,actor:s.actor,phase:s.phase,round:s.round,turn:s.turn,elapsedMs:d.elapsedMs,
     completeWorlds:d.completeWorlds,rollouts:d.rollouts,allowanceMs:d.allowanceMs,reservedMs:d.reservedMs,fallback:d.fallback,cacheHit:d.cacheHit}));
   return {stateFeatures:[],candidates:[{boundary:0,logit:0,probability:1,prefix:[d.action],actionFeatures:[]}],chosenIndex:0,stateHash:[],
     nodes:d.nodes,elapsedMs:d.elapsedMs,remainingBeforeMs:d.remainingBeforeMs??d.diagnostics?.remainingMs??5000,
     remainingAfterMs:d.remainingAfterMs??0,legalRootCount:0,representedRootCount:0};
 }};
 const config={seed,difficulty:'normal',humanFirst:true,yardSetup:'random'},start=performance.now();
 const played=await playPolicyGame({initialState:newGame(config),kernel,policyModelSha256:'paired-search-fresh-evaluation-v1',coreSha256:candidateHash,
   batchPlanSha256:'five-new-openings-swapped-seats',actionBudgetMs:5000,temperature:1,probabilityPolicy:'flat-v1'});
 assert.ok(played.complete);
 const components=referee.scores(played.state),totals=components.map(row=>row.reduce((a,b)=>a+b,0));assert.deepEqual(candidate.scores(played.state),components);
 let replay=newGame(config),steps=0;
 for(const a of played.checkpoint.actions){assert.ok(referee.actions(replay).some(x=>JSON.stringify(x)===JSON.stringify(a)));replay=referee.advance(replay,a);steps++;}
 assert.equal(replay.phase,'over');assert.deepEqual(referee.scores(replay),components);
 const macros=played.checkpoint.macros.filter(m=>m.kind==='dice');assert.equal(macros.length,18);
 const own=macros.filter(m=>m.actor===candidateSeat),other=macros.filter(m=>m.actor!==candidateSeat),calls=decisions.filter(d=>d.controller===arm);
 const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
 const replayBytes=Buffer.from(JSON.stringify({rulesVersion:2,config,actions:played.checkpoint.actions}));
 writeFileSync(resolve(out,tag+'.replay.json'),replayBytes);
 const execution=played.checkpoint.records.map(r=>({actor:r.actor,macroId:r.macroId,step:r.step,executedPrefix:r.executedPrefix,coreElapsedMs:r.coreElapsedMs,revealed:r.revealed}));
 const dataBytes=gzipSync(JSON.stringify({purpose:'evaluation-only',protocol,config,candidateSeat,decisions,execution,macros:played.checkpoint.macros}),{level:6});
 writeFileSync(resolve(out,tag+'.data.json.gz'),dataBytes);
 const result={arm,mode,seed,candidateSeat,candidateHash,baselineHash,modelSha256:modelHash,scores:totals,candidateScore:totals[candidateSeat],baselineScore:totals[1-candidateSeat],margin:totals[candidateSeat]-totals[1-candidateSeat],
   breakdown:components.map(row=>Object.fromEntries(labels.map((k,i)=>[k,row[i]]))),replay:tag+'.replay.json',replaySha256:sha(replayBytes),
   data:tag+'.data.json.gz',dataSha256:sha(dataBytes),
   durationMs:performance.now()-start,cppReplayTransitions:steps,candidateDiceCoreMeanMs:mean(own.map(m=>m.coreMs)),baselineDiceCoreMeanMs:mean(other.map(m=>m.coreMs)),
   maximumDiceCoreMs:Math.max(...macros.map(m=>m.coreMs)),maximumDiceWallMs:Math.max(...macros.map(m=>m.wallMs)),
   budgetViolations:macros.filter(m=>m.coreMs>5050||m.wallMs>5100),
   completeWorlds:calls.reduce((sum,d)=>sum+d.completeWorlds,0),completedTerminalRollouts:calls.reduce((sum,d)=>sum+d.rollouts,0),
   inferenceCalls:calls.reduce((sum,d)=>sum+d.inferenceCalls,0),searchedCalls:calls.filter(d=>d.selectedCount>0).length,
   fullyComparedRootCalls:calls.filter(d=>d.selectedCount>0&&d.comparedRoots===d.legalRoots).length,
   incompleteWorlds:calls.reduce((sum,d)=>sum+d.incompleteWorlds,0),fallbackCalls:calls.filter(d=>d.fallback).length,
   generationMs:calls.reduce((sum,d)=>sum+d.generationMs,0),inferenceMs:calls.reduce((sum,d)=>sum+d.inferenceMs,0),rolloutMs:calls.reduce((sum,d)=>sum+d.rolloutMs,0)};
 writeFileSync(resultPath,JSON.stringify(result,null,2)+'\n');results.push(result);
 writeFileSync(resolve(out,`progress-worker-${worker}.json`),JSON.stringify({completed:results.length,latest:result},null,2)+'\n');
 console.log(JSON.stringify({completed:true,arm,...result}));
}
writeFileSync(resolve(out,`results-worker-${worker}.json`),JSON.stringify({status:'complete',worker,workers,protocol,results},null,2)+'\n');
