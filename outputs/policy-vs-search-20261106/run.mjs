// Policy operation 9 versus genuine C++ search operation 3; no learned opponent substituted.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
const root=dirname(fileURLToPath(import.meta.url)),project=resolve(root,'../..');
const arm=process.argv[2];assert.ok(['uct-mcts','default-search','strongest-legacy'].includes(arm));
const worker=Number(process.argv[3]??0),workers=Number(process.argv[4]??1);
assert.ok(Number.isInteger(worker)&&worker>=0&&worker<workers);
const out=resolve(root,arm);mkdirSync(out,{recursive:true});
const frozen=resolve(project,'outputs/policy-overnight-20261105/executor');
const {instantiateCore}=await import(pathToFileURL(resolve(frozen,'src/game/wasm/bridge.ts')));
const {newGame}=await import(pathToFileURL(resolve(frozen,'src/game/engine.ts')));
const {playPolicyGame,policyCandidates}=await import(pathToFileURL(resolve(frozen,'scripts/policy-selfplay.ts')));
const sha=b=>createHash('sha256').update(b).digest('hex');
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const policyPath=resolve(project,'outputs/policy-overnight-20261105/checkpoints/generation-12694/after.wasm');
const modelPath=resolve(project,'outputs/policy-overnight-20261105/checkpoints/generation-12694/policy-model.json');
const opponentPath=resolve(root,'frozen',arm+'.wasm');
const policyBytes=readFileSync(policyPath),opponentBytes=readFileSync(opponentPath);
const policyHash=sha(policyBytes),opponentHash=sha(opponentBytes),modelHash=sha(readFileSync(modelPath));
assert.equal(modelHash,'6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30');
assert.equal(opponentHash,{'uct-mcts':'bd271556ce6706970b7af8b06a232a49a58cff85b32e268e1113235f23a42ffe','default-search':'4c26c6de08ed03531412620b7e989be61ad2eed98365ddb3f773f90c90517d42','strongest-legacy':'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6'}[arm]);
const protocol={arm,policyPath,opponentPath,policyWasmSha256:policyHash,opponentWasmSha256:opponentHash,policyModelSha256:modelHash,
  policyVersion:'Night-run final generation 12694',opponentAlgorithm:arm==='uct-mcts'?'Archived UCT over atomic dice-action choices; no neural network':'Production generic action-chain beam and Monte Carlo terminal comparisons; no UCT tree',
  seedStart:6200000,uniqueOpenings:5,games:10,swappedModelSeats:true,completeDiceActionBudgetMs:5000,
  policyTemperature:1,candidatePolicy:'prefix-v1',probabilityPolicy:'flat-v1',
  timeControl:'Real clocks, normal difficulty gives search shared 5000ms C++ macro budget; policy calls reuse remaining wall budget. No extra allowance for linked choices.',
  decisionInterfaces:{policy:'C++ operation 9 (policy candidates and sampling)',opponent:'C++ operation 3 (native search, not another policy model)'},
  startedAt:new Date().toISOString()};
writeFileSync(resolve(out,'protocol.json'),JSON.stringify(protocol,null,2)+'\n');
const games=[];let transitions=0;
for(let pair=0;pair<5;pair++)for(let policySeat=0;policySeat<2;policySeat++){
 if((pair*2+policySeat)%workers!==worker)continue;
 const seed=6200000+pair,tag=`game-${seed}-policy-seat-${policySeat}`;
 assert.ok(!existsSync(resolve(out,tag+'.json')),'Do not silently rerun completed games');
 const [policy,opponent,ref]=await Promise.all([instantiateCore(policyBytes),instantiateCore(opponentBytes),instantiateCore(policyBytes)]);
 const searchCalls=[];let actionCount=0;
 const kernel={actions:s=>ref.actions(s),scores:s=>ref.scores(s),advance:(s,a)=>{
   const next=ref.advance(s,a);assert.deepEqual(opponent.advance(s,a),next);actionCount++;
   return next;
 },propose:(s,o)=>{
   if(s.actor===policySeat)return policyCandidates(policy,s,o);
   const t=performance.now(),d=opponent.choose(s),wallMs=performance.now()-t;
   const legal=ref.actions(s);assert.ok(legal.some(a=>JSON.stringify(a)===JSON.stringify(d.action)));
   const legalCount=legal.length,diag=d.diagnostics??{};
   searchCalls.push({step:s.steps,round:s.round,turn:s.turn,phase:s.phase,actor:s.actor,nodes:d.nodes,elapsedMs:d.elapsedMs,wallMs,diagnostics:diag});
   console.log(JSON.stringify({arm,seed,policySeat,phase:s.phase,round:s.round,turn:s.turn,searchMs:d.elapsedMs,nodes:d.nodes,algorithm:diag.algorithm}));
   // A one-action execution adapter only, not a policy probability distribution.
   return {stateFeatures:[],candidates:[{boundary:0,logit:0,probability:1,prefix:[d.action],actionFeatures:[]}],chosenIndex:0,stateHash:[],
     nodes:d.nodes,elapsedMs:d.elapsedMs,remainingBeforeMs:diag.remainingMs??5000,
     remainingAfterMs:Math.max(0,(diag.remainingMs??5000)-d.elapsedMs),legalRootCount:legalCount,
     representedRootCount:diag.retainedRoots??0};
 }};
 const config={seed,difficulty:'normal',humanFirst:true,yardSetup:'random'};
 const started=performance.now();
 const played=await playPolicyGame({initialState:newGame(config),kernel,policyModelSha256:'policy-vs-search-evaluation-common-rng-v1',coreSha256:policyHash,
   batchPlanSha256:'five-fresh-openings-swapped-seats-v1',actionBudgetMs:5000,temperature:1,probabilityPolicy:'flat-v1'});
 assert.ok(played.complete);
 const components=ref.scores(played.state),totals=components.map(r=>r.reduce((a,b)=>a+b,0));
 assert.deepEqual(opponent.scores(played.state),components);
 let replay=newGame(config);
 for(const a of played.checkpoint.actions){assert.ok(ref.actions(replay).some(x=>JSON.stringify(x)===JSON.stringify(a)));replay=ref.advance(replay,a);transitions++;}
 assert.equal(replay.phase,'over');assert.deepEqual(ref.scores(replay),components);
 const macros=played.checkpoint.macros.filter(m=>m.kind==='dice');assert.equal(macros.length,18);
 const policyMacros=macros.filter(m=>m.actor===policySeat),searchMacros=macros.filter(m=>m.actor!==policySeat);
 const budgetViolations=macros.filter(m=>m.coreMs>5050||m.wallMs>5100);
 const policyRecords=played.checkpoint.records.filter(r=>r.actor===policySeat);
 assert.ok(policyRecords.every(r=>r.legalRootCount===r.representedRootCount));
 const uctCalls=searchCalls.filter(r=>r.diagnostics.algorithm===1&&r.nodes>0);
 if(arm==='uct-mcts')assert.ok(uctCalls.length>0,'Opponent did not run UCT');
 for(const record of played.checkpoint.records){
   record.controller=record.actor===policySeat?'trained-policy':'search-opponent';
   if(record.controller==='search-opponent')for(const k of ['stateFeatures','candidates','chosenIndex','behaviorProbability','probabilities','softmaxTemperature','probabilityPolicy','inputModelSha256','policyRngBefore','policyRngAfter','unitRandom','legalRootCount','representedRootCount'])delete record[k];
 }
 const replayBytes=Buffer.from(JSON.stringify({rulesVersion:2,config,actions:played.checkpoint.actions}));
 writeFileSync(resolve(out,tag+'.replay.json'),replayBytes);
 writeFileSync(resolve(out,tag+'.data.json.gz'),gzipSync(JSON.stringify({purpose:'evaluation-only',protocol,config,policySeat,...played.checkpoint,searchCalls}),{level:6}));
 const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;
 const game={seed,policySeat,scores:totals,policyScore:totals[policySeat],opponentScore:totals[1-policySeat],margin:totals[policySeat]-totals[1-policySeat],
  breakdown:components.map(r=>Object.fromEntries(labels.map((k,i)=>[k,r[i]]))),replay:tag+'.replay.json',replaySha256:sha(replayBytes),
  durationMs:performance.now()-started,transitions:actionCount,policyDiceCoreMeanMs:mean(policyMacros.map(m=>m.coreMs)),searchDiceCoreMeanMs:mean(searchMacros.map(m=>m.coreMs)),
  maximumDiceCoreMs:Math.max(...macros.map(m=>m.coreMs)),maximumDiceWallMs:Math.max(...macros.map(m=>m.wallMs)),budgetViolations,
  uctSearchCalls:uctCalls.length,searchCalls:searchCalls.length,policyAllLegalFirstActionsRepresented:true};
 writeFileSync(resolve(out,tag+'.json'),JSON.stringify(game,null,2)+'\n');games.push(game);
 writeFileSync(resolve(out,`progress-worker-${worker}.json`),JSON.stringify({status:'running',completedGames:games.length,latest:game},null,2)+'\n');
 console.log(JSON.stringify({completed:true,arm,...game}));
}
if(workers>1){writeFileSync(resolve(out,`results-worker-${worker}.json`),JSON.stringify({status:'complete',worker,workers,protocol,results:games,cppReplayTransitions:transitions},null,2)+'\n');process.exit(0);}
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const result={...protocol,status:'complete',finishedAt:new Date().toISOString(),policyWins:games.filter(g=>g.margin>0).length,
 draws:games.filter(g=>g.margin===0).length,policyLosses:games.filter(g=>g.margin<0).length,policyMean:mean(games.map(g=>g.policyScore)),
 opponentMean:mean(games.map(g=>g.opponentScore)),meanMargin:mean(games.map(g=>g.margin)),
 pairedMeanMargins:Array.from({length:5},(_,i)=>mean(games.slice(i*2,i*2+2).map(g=>g.margin))),
 cppReplayTransitions:transitions,allSevenScoreComponentsChecked:true,allRuleTransitionsAgreeAcrossCores:true,
 budgetViolations:games.flatMap(g=>g.budgetViolations),results:games};
writeFileSync(resolve(out,'results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,results:undefined}));
