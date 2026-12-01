// Read-only replay/ledger audit. Never invokes either search controller.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
const root=resolve(process.argv[2]??'outputs/uct-policy-rollout-20261107');
assert.ok(!existsSync(resolve(root,'verification.json')),'Preserve completed verification');
const read=p=>JSON.parse(readFileSync(p,'utf8')),sha=x=>createHash('sha256').update(x).digest('hex'),key=x=>JSON.stringify(x);
const protocol=read(resolve(root,'experiment-protocol.json')),protocolSha256=sha(key(protocol));
const frozen=read(resolve(root,'executor-manifest.json')),files=[];
function walk(dir){for(const item of readdirSync(dir,{withFileTypes:true})){
 const path=resolve(dir,item.name);assert.ok(!item.isSymbolicLink());
 if(item.isDirectory())walk(path);else files.push(relative(root,path));
}}
for(const dir of ['core','executor','frozen'])walk(resolve(root,dir));files.push('experiment-protocol.json','mechanism-probe.json');
assert.deepEqual(Object.keys(frozen.files).sort(),files.sort());
for(const [file,hash]of Object.entries(frozen.files))assert.equal(sha(readFileSync(resolve(root,file))),hash,file);
assert.equal(protocol.games,20);assert.equal(protocol.gamesPerArm,10);assert.equal(protocol.uniqueOpenings,5);assert.equal(protocol.swappedSeats,true);
assert.deepEqual(protocol.seeds,[7000000,7000001,7000002,7000003,7000004]);
assert.equal(protocol.completeDiceActionBudgetMs,5000);assert.equal(protocol.explorationScoreUnits,20);
const {instantiateCore}=await import(pathToFileURL(resolve(root,'executor/src/game/wasm/bridge.ts')).href);
const {newGame}=await import(pathToFileURL(resolve(root,'executor/src/game/engine.ts')).href);
const baselineBytes=readFileSync(resolve(root,'frozen/strongest-legacy.wasm')),candidateBytes=readFileSync(resolve(root,'core/after.wasm'));
assert.equal(sha(baselineBytes),protocol.baselineSha256);assert.equal(sha(candidateBytes),protocol.candidateSha256);
assert.equal(protocol.baselineSha256,'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
const referee=await instantiateCore(baselineBytes),candidate=await instantiateCore(candidateBytes);
const build=read(resolve(root,'core/manifest.json'));
assert.equal(sha(readFileSync(resolve(root,'core/policy-model.json'))),protocol.modelSha256);
assert.equal(protocol.modelSha256,'6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30');
const oldSource=readFileSync(resolve(root,'frozen/uniform-parent.cpp'),'utf8'),newSource=readFileSync(resolve(root,'core/uct-policy-rollout.cpp'),'utf8');
assert.equal(sha(oldSource),build.parentUctSourceSha256);
const between=(text,start,end)=>text.slice(text.indexOf(start),text.indexOf(end,text.indexOf(start)));
assert.equal(between(newSource,'struct UniformEdge {','// Included only in isolated training cores.'),between(oldSource,'struct UniformEdge {','bool uniformRollout('));
assert.equal(between(newSource,'Action uniformSearch(','void writeUniformTrace(').replace('  policyRolloutTrace = {};\n',''),between(oldSource,'Action uniformSearch(','void writeUniformTrace('));
for(const forbidden of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'rankNodes(', 'positionValue('])assert.ok(!newSource.includes(forbidden));

const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const sum=row=>row.reduce((a,b)=>a+b,0),near=(a,b,label)=>assert.ok(Math.abs(a-b)<1e-5,`${label}: ${a} != ${b}`);
const results=[],aggregate={games:0,cppTransitions:0,diceMacros:0,candidateSearches:0,fullRootCoverage:0,
 candidateCalls:0,uniformFallbacks:0,completedRollouts:0,terminalTreeHits:0,incompleteSimulations:0,
 chanceObservationCalls:0,postRevealBranchCalls:0,postRevealNewSearches:0,postRevealExactReuse:0,postRevealFallbacks:0,
 maximumDiceCoreMs:0,maximumDiceWallMs:0};
const byArm={};
for(const armIndex of [0,1]){
 const arm=armIndex?'policy-rollout':'uniform-control',beforeAggregate={...aggregate};
 for(let i=0;i<10;i++){
 const tag=`game-${i+1}`,result=read(resolve(root,arm,'games',tag+'.json'));
 const replayBytes=readFileSync(resolve(root,arm,'games',tag+'.replay.json')),dataBytes=readFileSync(resolve(root,arm,'games',tag+'.data.json.gz'));
 assert.equal(sha(replayBytes),result.replaySha256);assert.equal(sha(dataBytes),result.dataSha256);
 const replay=JSON.parse(replayBytes),data=JSON.parse(gunzipSync(dataBytes));
 assert.equal(result.arm,arm);assert.equal(result.armIndex,armIndex);assert.equal(data.arm,arm);assert.equal(data.armIndex,armIndex);
 assert.equal(result.index,i+1);assert.equal(result.seed,protocol.seeds[Math.floor(i/2)]);assert.equal(result.candidateSeat,i%2);
 assert.equal(result.protocolSha256,protocolSha256);assert.equal(result.candidateSha256,protocol.candidateSha256);
 assert.equal(result.baselineSha256,protocol.baselineSha256);assert.equal(data.protocolSha256,protocolSha256);
 assert.deepEqual(data.protocol,protocol);assert.deepEqual(data.config,replay.config);
 assert.equal(replay.config.seed,result.seed);assert.equal(data.candidateSeat,result.candidateSeat);
 const states=[newGame(replay.config)];
 for(const action of replay.actions){
   const before=states.at(-1);assert.ok(referee.actions(before).some(legal=>key(legal)===key(action)));
   const after=referee.advance(before,action);assert.deepEqual(candidate.advance(before,action),after);
   states.push(after);aggregate.cppTransitions++;
 }
 const final=states.at(-1);assert.equal(final.phase,'over');
 const score7=referee.scores(final);assert.deepEqual(candidate.scores(final),score7);
 assert.deepEqual(score7.map(sum),result.scores);
 assert.deepEqual(score7.map(row=>Object.fromEntries(labels.map((label,i)=>[label,row[i]]))),result.breakdown);
 assert.equal(result.candidateScore,result.scores[result.candidateSeat]);assert.equal(result.baselineScore,result.scores[1-result.candidateSeat]);
 assert.equal(result.margin,result.candidateScore-result.baselineScore);assert.equal(result.cppReplayTransitions,replay.actions.length);
 assert.equal(replay.actions.filter(a=>a.type==='place').length,18);
 const dice=data.macros.filter(m=>m.kind==='dice');assert.equal(dice.length,18);aggregate.diceMacros+=dice.length;
 assert.equal(data.execution.length,data.decisions.length);
 const macros=new Map(data.macros.map(m=>[m.id,m])),ledgers=new Map(),seen=new Set();
 for(let j=0;j<data.decisions.length;j++){
   const d=data.decisions[j],e=data.execution[j],s=states[e.step],m=macros.get(e.macroId);
   assert.ok(s&&m);assert.equal(d.step,s.steps);assert.equal(d.actor,s.actor);assert.equal(d.phase,s.phase);
   assert.equal(d.round,s.round);assert.equal(d.turn,s.turn);assert.ok(!seen.has(e.step));seen.add(e.step);
   assert.equal(e.executedPrefix.length,1);assert.equal(e.executedPrefix[0].step,e.step);
   assert.deepEqual(d.action,replay.actions[e.step]);assert.deepEqual(e.executedPrefix[0].action,d.action);
   near(e.coreElapsedMs,d.elapsedMs,'Core elapsed');
   const ledger=ledgers.get(m.id)??{spent:0,calls:0,nodes:0,reveal:false};
   if(s.actor===result.candidateSeat){
     aggregate.candidateCalls++;assert.equal(d.controller,arm);
     assert.equal(d.rolloutMode,armIndex);assert.equal(d.modelCandidates,4*d.policyDecisions);
     for(const field of ['policyDecisions','modelCandidates','proposalTransitions','executedRolloutTransitions','forcedRolloutChoices','biasedChoices'])assert.ok(Number.isInteger(d[field])&&d[field]>=0,field);
     assert.ok(d.biasedChoices<=d.policyDecisions);assert.ok(d.maxLogitRange>=0&&Number.isFinite(d.maxLogitRange));
     if(!armIndex)assert.equal(d.policyDecisions+d.modelCandidates+d.proposalTransitions+d.executedRolloutTransitions,0);
     else assert.ok(d.nodes>=d.proposalTransitions+d.executedRolloutTransitions);
     for(const name of ['elapsedMs','spentBeforeMs','spentAfterMs','remainingBeforeMs','allocatedMs','remainingAfterMs'])
       assert.ok(Number.isFinite(d[name])&&d[name]>=0,name);
     assert.equal(d.iterations,d.rollouts+d.terminalHits);
     near(d.remainingBeforeMs,Math.max(0,d.totalMacroBudgetMs-d.spentBeforeMs),'Remaining before');
     near(d.remainingAfterMs,Math.max(0,d.totalMacroBudgetMs-d.spentAfterMs),'Remaining after');
     assert.ok(d.spentAfterMs>=d.spentBeforeMs);
     assert.ok(d.allocatedMs<=d.remainingBeforeMs);
     assert.ok(d.elapsedMs<=d.remainingBeforeMs+15);
     // Internal spent excludes codec/serializer overhead, checked conservatively.
     if(m.kind==='dice') assert.ok(d.remainingBeforeMs<=Math.max(0,5000-ledger.spent)+15,'Fresh budget issued to a linked dice choice');
     if(d.roots.length){
       aggregate.candidateSearches++;
       assert.deepEqual(d.roots.map(e=>key(e.action)).sort(),referee.actions(s).map(key).sort());
       assert.equal(d.rootVisits,d.rootLeafVisits+sum(d.roots.map(e=>e.visits)));
       assert.ok(d.rootVisits>=d.iterations);
       if(d.roots.every(e=>e.visits>0))aggregate.fullRootCoverage++;
       const chosen=d.roots.find(e=>key(e.action)===key(d.action));assert.ok(chosen);
       if(!d.fallback){
         if(d.exactStop){assert.ok(d.roots.every(e=>e.solved&&!e.chance));assert.equal(chosen.exact,Math.max(...d.roots.map(e=>e.exact)));}
         else assert.equal(chosen.visits,Math.max(...d.roots.map(e=>e.visits)));
       }
       for(const edge of d.roots){
         assert.ok(Number.isFinite(edge.sum));assert.ok(Number.isInteger(edge.visits)&&edge.visits>=0);
         assert.ok(!edge.solved||!edge.chance,'Chance edge incorrectly marked exact');
       }
     }
     aggregate.uniformFallbacks+=d.fallback;aggregate.completedRollouts+=d.rollouts;
     aggregate.terminalTreeHits+=d.terminalHits;aggregate.incompleteSimulations+=d.incomplete;
     aggregate.chanceObservationCalls+=d.roots.some(e=>e.chance&&e.observations>1)?1:0;
     if(m.kind==='dice'&&ledger.reveal&&referee.actions(s).length>1&&!d.cacheHit){
       aggregate.postRevealBranchCalls++;aggregate.postRevealNewSearches+=d.iterations>0?1:0;
       aggregate.postRevealExactReuse+=d.exactStop&&d.iterations===0&&d.reusedVisits>0?1:0;
       aggregate.postRevealFallbacks+=d.fallback;
     }
   }else assert.equal(d.controller,'legacy-1041');
   ledger.spent+=d.elapsedMs;ledger.calls++;ledger.nodes+=d.nodes;
   const after=states[e.step+1],revealed=s.rng!==after.rng||s.decks.some((deck,i)=>deck.length!==after.decks[i].length);
   assert.equal(Boolean(e.revealed),revealed);ledger.reveal||=revealed;ledgers.set(m.id,ledger);
 }
 for(const m of data.macros){
   const ledger=ledgers.get(m.id)??{spent:0,calls:0,nodes:0};
   near(m.coreMs,ledger.spent,'Macro spent');assert.equal(m.calls,ledger.calls);assert.equal(m.nodes,ledger.nodes);
   if(m.kind==='dice'){assert.ok(m.coreMs<=5050);assert.ok(m.wallMs<=5100);}
 }
 assert.equal(result.budgetViolations.length,0);
 near(result.maximumDiceCoreMs,Math.max(...dice.map(m=>m.coreMs)),'Max core');
 near(result.maximumDiceWallMs,Math.max(...dice.map(m=>m.wallMs)),'Max wall');
 aggregate.maximumDiceCoreMs=Math.max(aggregate.maximumDiceCoreMs,result.maximumDiceCoreMs);
 aggregate.maximumDiceWallMs=Math.max(aggregate.maximumDiceWallMs,result.maximumDiceWallMs);
 results.push({arm,index:i+1,seed:result.seed,candidateSeat:result.candidateSeat,margin:result.margin,maximumDiceCoreMs:result.maximumDiceCoreMs,maximumDiceWallMs:result.maximumDiceWallMs,transitions:replay.actions.length});aggregate.games++;
}
 byArm[arm]=Object.fromEntries(Object.entries(aggregate).map(([field,value])=>[field,value-beforeAggregate[field]]));
 byArm[arm].maximumDiceCoreMs=Math.max(...results.filter(r=>r.arm===arm).map(r=>r.maximumDiceCoreMs));
 byArm[arm].maximumDiceWallMs=Math.max(...results.filter(r=>r.arm===arm).map(r=>r.maximumDiceWallMs));
}
assert.equal(sha(readFileSync('native/white_castle.cpp')),protocol.productionSourceSha256);
assert.equal(sha(readFileSync('src/game/wasm/white-castle.wasm')),protocol.productionWasmSha256);
writeFileSync(resolve(root,'verification.json'),JSON.stringify({status:'pass',frozenFiles:Object.keys(frozen.files).length,
 aggregate,byArm,results,productionUnchanged:true,verifiedAt:new Date().toISOString()},null,2)+'\n');
console.log(JSON.stringify(aggregate,null,2));
