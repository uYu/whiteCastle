// Evaluation orchestration only; all rules, actions, transitions and scores C++.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {playPolicyGame} from './policy-selfplay.ts';
import {policyRolloutDecision} from './uct-policy-rollout.ts';
const root=resolve(process.argv[2]),armIndex=Number(process.argv[3]),worker=Number(process.argv[4]),workers=Number(process.argv[5]);
assert.ok(armIndex===0||armIndex===1);const arm=armIndex?'policy-rollout':'uniform-control';
const sha=x=>createHash('sha256').update(x).digest('hex'),key=x=>JSON.stringify(x);
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const frozen=read(resolve(root,'executor-manifest.json'));
for(const [file,hash] of Object.entries(frozen.files))assert.equal(sha(readFileSync(resolve(root,file))),hash,file);
const protocol=read(resolve(root,'experiment-protocol.json')),protocolSha256=sha(key(protocol));
const candidateBytes=readFileSync(resolve(root,'core/after.wasm')),baselineBytes=readFileSync(resolve(root,'frozen/strongest-legacy.wasm'));
assert.equal(sha(candidateBytes),protocol.candidateSha256);assert.equal(sha(baselineBytes),protocol.baselineSha256);
const out=resolve(root,arm,'games');mkdirSync(out,{recursive:true});
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const sum=row=>row.reduce((a,b)=>a+b,0);
for(const [pair,seed] of protocol.seeds.entries())for(const candidateSeat of [0,1]){
 const index=pair*2+candidateSeat;if(index%workers!==worker)continue;
 const tag=`game-${index+1}`,resultPath=resolve(out,tag+'.json');
 assert.ok(!existsSync(resultPath),'Do not overwrite a completed evaluation');
 const [candidate,baseline,referee]=await Promise.all([instantiateCore(candidateBytes),instantiateCore(baselineBytes),instantiateCore(baselineBytes)]);
 const decisions=[];
 const kernel={actions:s=>referee.actions(s),scores:s=>referee.scores(s),advance:(s,a)=>{
   const next=referee.advance(s,a);assert.deepEqual(candidate.advance(s,a),next,'C++ transition mismatch');return next;
 },propose:(s,options)=>{
   const own=s.actor===candidateSeat,begin=performance.now();
   const decision=own?policyRolloutDecision(candidate,s,{mode:armIndex,total:options.totalMacroBudgetMs}):baseline.choose(s);
   const wallMs=performance.now()-begin;
   if(own){
     assert.equal(decision.iterations,decision.rollouts+decision.terminalHits);
     assert.equal(decision.rolloutMode,armIndex);
     assert.equal(decision.modelCandidates,4*decision.policyDecisions);
     if(!armIndex)assert.equal(decision.modelCandidates+decision.proposalTransitions,0);
     if(decision.roots.length){
       assert.equal(decision.rootVisits,decision.rootLeafVisits+decision.roots.reduce((n,e)=>n+e.visits,0));
       assert.deepEqual(decision.roots.map(e=>key(e.action)).sort(),referee.actions(s).map(key).sort());
     }
   }
   decisions.push({step:s.steps,actor:s.actor,phase:s.phase,round:s.round,turn:s.turn,
     controller:own?arm:'legacy-1041',totalMacroBudgetMs:options.totalMacroBudgetMs,wallMs,...decision});
   console.log(key({index:index+1,step:s.steps,controller:own?arm:'legacy',round:s.round,turn:s.turn,
     elapsedMs:decision.elapsedMs,iterations:decision.iterations,rollouts:decision.rollouts,maxDepth:decision.maxDepth,cacheHit:decision.cacheHit}));
   return {stateFeatures:[],candidates:[{boundary:0,logit:0,probability:1,prefix:[decision.action],actionFeatures:[]}],
     chosenIndex:0,stateHash:[],nodes:decision.nodes,elapsedMs:decision.elapsedMs,
     remainingBeforeMs:decision.remainingBeforeMs??decision.diagnostics?.remainingMs??5000,
     remainingAfterMs:decision.remainingAfterMs??0,legalRootCount:decision.roots?.length??0,representedRootCount:decision.roots?.length??0};
 }};
 const config={seed,difficulty:'normal',humanFirst:true,yardSetup:'random'},begin=performance.now();
 const played=await playPolicyGame({initialState:newGame(config),kernel,policyModelSha256:protocol.modelSha256,
   coreSha256:protocol.candidateSha256,batchPlanSha256:protocolSha256,actionBudgetMs:5000,temperature:1,
   onBoundary:(checkpoint,state)=>{
     writeFileSync(resolve(out,tag+'.partial.replay.json'),key({version:1,rulesVersion:2,config,actions:checkpoint.actions}));
     writeFileSync(resolve(out,tag+'.partial.json'),key({seed,candidateSeat,phase:state.phase,round:state.round,turn:state.turn,
       protocolSha256,components:referee.scores(state),macros:checkpoint.macros}));
   }});
 assert.ok(played.complete);
 const components=referee.scores(played.state),scores=components.map(sum);
 assert.deepEqual(candidate.scores(played.state),components);
 const replay={version:1,rulesVersion:2,config,actions:played.checkpoint.actions};
 const replayBytes=Buffer.from(key(replay));writeFileSync(resolve(out,tag+'.replay.json'),replayBytes);
 const execution=played.checkpoint.records.map(r=>({actor:r.actor,macroId:r.macroId,step:r.step,
   coreElapsedMs:r.coreElapsedMs,executedPrefix:r.executedPrefix,revealed:r.revealed}));
 assert.equal(execution.length,decisions.length);
 const dataBytes=gzipSync(key({protocol,protocolSha256,arm,armIndex,config,candidateSeat,decisions,execution,macros:played.checkpoint.macros}),{level:6});
 writeFileSync(resolve(out,tag+'.data.json.gz'),dataBytes);
 const dice=played.checkpoint.macros.filter(m=>m.kind==='dice');assert.equal(dice.length,18);
 const result={arm,armIndex,index:index+1,seed,candidateSeat,candidateSha256:protocol.candidateSha256,baselineSha256:protocol.baselineSha256,
   protocolSha256,scores,candidateScore:scores[candidateSeat],baselineScore:scores[1-candidateSeat],margin:scores[candidateSeat]-scores[1-candidateSeat],
   breakdown:components.map(row=>Object.fromEntries(labels.map((label,i)=>[label,row[i]]))),
   replay:tag+'.replay.json',replaySha256:sha(replayBytes),data:tag+'.data.json.gz',dataSha256:sha(dataBytes),
   cppReplayTransitions:replay.actions.length,durationMs:performance.now()-begin,
   maximumDiceCoreMs:Math.max(...dice.map(m=>m.coreMs)),maximumDiceWallMs:Math.max(...dice.map(m=>m.wallMs)),
   budgetViolations:dice.filter(m=>m.coreMs>5050||m.wallMs>5100)};
 writeFileSync(resultPath,JSON.stringify(result,null,2)+'\n');
 console.log(key({completed:true,worker,...result}));
}
writeFileSync(resolve(root,`${arm}-worker-${worker}-complete.json`),key({worker,status:'complete'}));
