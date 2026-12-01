// Replays only: C++ owns legality, transitions, scores, and public features.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,existsSync,copyFileSync,renameSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {newGame as historicalNewGame} from '../outputs/uct-value-offline-20261107/executor/src/game/engine.ts';
import {offlineFeatures,offlineValue} from './uct-value-offline.ts';
import {e1Probe} from './e1-value-cutoff.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/value-opening-retrain-20261115-v2'),parent=resolve('outputs/uct-value-offline-20261107');
assert.ok(!existsSync(join(root,'protocol.json')),'Use a fresh experiment directory');mkdirSync(root,{recursive:true});
for(const dir of ['data','replays','executor'])mkdirSync(join(root,dir),{recursive:true});
const sha=(x:any)=>createHash('sha256').update(x).digest('hex');
const oldManifest=JSON.parse(read(join(parent,'dataset-manifest.json'),'utf8'));
const screens=JSON.parse(read('outputs/value-cutoff-archive-screen-20261115/diagnosis.json','utf8'));
const records:any[]=oldManifest.games.map((g:any)=>({...g,sourceRoot:parent,sourceReplay:join(parent,g.replay),retainedSteps:true}));
for(const c of screens.cohorts)for(const g of c.rows)records.push({id:`screen-${g.key??g.id??g.game}-${c.id}`,seed:g.seed,generation:null,split:c.id,family:'retrospective-screen',scores:g.totals,target:g.scores,sourceReplay:g.replayPath,retainedSteps:false});
const splitBySeed=new Map<number,string>();for(const g of records){assert.ok(!splitBySeed.has(g.seed)||splitBySeed.get(g.seed)===g.split,'Seed crosses roles');splitBySeed.set(g.seed,g.split);}
const protocol={id:'opening-value-archive-retrain-v2',previousQualificationAttempt:'outputs/value-opening-retrain-20261115/status.json',authorization:'User requested unchanged-network retraining from existing saves, with opening as focus and no new games.',
 ruleReplay:'Original 1030 archives use their frozen C++ extract core and frozen opening preparation; 70 later benchmark games use current C++ core. No TypeScript transitions or scoring are used.',
 historicalRuleCoreSha256:sha(read(join(parent,'extract-core/after.wasm'))),historicalFeatureCoreSha256:sha(read(join(parent,'value-core/after.wasm'))),historicalOpeningSourceSha256:sha(read(join(parent,'executor/src/game/engine.ts'))),
 newGames:0,newTrainingRuns:1,architecture:[4096,16,1],featureVersion:3,activation:'tanh',objective:'antisymmetric-terminal-margin-residual-v1',scale:50,
 training:{epochs:40,batchSize:256,learningRate:.001,l2:1e-5,seed:20261107,initialization:'same fresh random initialization algorithm, no warm start',selection:'minimum original validation seed-weighted MSE across augmented observations; no test-based selection'},
 dataChange:'Union original sampled actual steps with the first Turn observation of every complete dice action and every actual Draft root; never add repeated trade-Turn states or counterfactual branches.',
 weighting:'Equal training game weight, equal state weight within game; no opening score bonus, phase-specific loss weight, or manual shaping.',
 primaryEvaluation:'Round1 first complete-dice-action observations (six per game), raw final P0-P1 RMSE vs frozen handcrafted positionValue; first own move (turn0/1) and draft roots separately reported.',
 secondaryEvaluation:'Round2/3 first-action observations and all preserved sampled states; equal seeds, equal games per seed; paired whole-seed bootstrap20,000, analysis seed20261115.',
 evaluationRole:'All external sets are previously observed retrospective benchmarks, never used in fitting or checkpoint selection; no fresh holdout or playing-strength claim.',
 deploymentCaveat:'The prior E1 hook only replaces roundHorizonValue at round3 start. Improving opening-state predictions alone cannot establish better opening moves through that hook.',
 frozenModelSha256:sha(read(join(parent,'model.json'))),sourceDatasetSha256:sha(read(join(parent,'dataset-manifest.json'))),corePath:'outputs/value-cutoff-e1-20261115/cores/common.wasm',
 coreSha256:sha(read('outputs/value-cutoff-e1-20261115/cores/common.wasm')),rulesSourceSha256:sha(read('native/white_castle.cpp')),
 records:records.map(g=>({id:g.id,seed:g.seed,split:g.split,family:g.family,sourceReplay:g.sourceReplay,sourceReplaySha256:sha(read(g.sourceReplay))})),createdAt:new Date().toISOString()};
write(join(root,'protocol.json'),JSON.stringify(protocol,null,2));copyFileSync('scripts/retrain-opening-value-data.ts',join(root,'executor/extract.ts'));
const [core,feature,historicalCore,historicalFeature]=await Promise.all([instantiateCore(read('src/game/wasm/white-castle.wasm')),instantiateCore(read(protocol.corePath)),instantiateCore(read(join(parent,'extract-core/after.wasm'))),instantiateCore(read(join(parent,'value-core/after.wasm')))]);
const manifest:any={schemaVersion:2,protocolSha256:sha(read(join(root,'protocol.json'))),counts:{},cppTransitions:0,games:[]};
const status:any={status:'extracting',completed:0,total:records.length,startedAt:new Date().toISOString(),newGames:0};
const flush=()=>{write(join(root,'status.tmp'),JSON.stringify(status,null,2));renameSync(join(root,'status.tmp'),join(root,'status.json'));};flush();
try{
 for(const g of records){
  const raw=read(g.sourceReplay),save=JSON.parse(raw.toString());const original=g.retainedSteps?JSON.parse(gunzipSync(read(join(g.sourceRoot,g.data))).toString()):null;
  if(g.retainedSteps){assert.equal(sha(raw),g.replaySha256);assert.equal(sha(read(join(g.sourceRoot,g.data))),g.dataSha256);}
  const prior=new Map<number,any>((original?.states??[]).map((r:any)=>[r.step,r]));
  const referee=g.retainedSteps?historicalCore:core,encoder=g.retainedSteps?historicalFeature:feature;
  let s:Game=g.retainedSteps?historicalNewGame(save.config):newGame(save.config);const roots=new Set<string>(),selected:any[]=[];let started=false,turnCount=0,transitions=0;
  for(const a of save.actions){
   const isMacroStart=s.phase==='turn'&&!roots.has(`dice:${s.round}:${s.turn}`);
   if(isMacroStart){roots.add(`dice:${s.round}:${s.turn}`);started=true;turnCount++;}
   const draftRoot=s.phase==='draft';
   if(isMacroStart||draftRoot||prior.has(s.steps)){
    const old=prior.get(s.steps),stage=isMacroStart?'dice':draftRoot?'setup':old.stage;
    const {scores:current,features}=offlineFeatures(encoder,s),v=offlineValue(encoder,s),manual=e1Probe(feature,s,30)[0];
    assert.deepEqual(current,referee.scores(s));
    if(old){assert.equal(old.phase,s.phase);assert.equal(old.round,s.round);assert.deepEqual(current,old.current,'Prior sampled-state scores changed');assert.deepEqual(features,old.features,'Frozen feature representation changed');}
    selected.push({step:s.steps,round:s.round,turn:s.turn,phase:s.phase,stage,actor:s.actor,current,features,
      macroStart:isMacroStart,draftRoot,retainedSample:!!old,baselineOld:v.prediction0,baselineManual:manual,baselineCurrent:v.current});
   }
   s=referee.advance(s,a);transitions++;
  }
  assert.equal(s.phase,'over');assert.equal(turnCount,18);assert.equal(selected.filter(r=>r.macroStart&&r.round===1).length,6);
  const scores=referee.scores(s);assert.deepEqual(scores,g.target,'Full archived C++ score changed');assert.deepEqual(scores.map((r:number[])=>r.reduce((a,b)=>a+b,0)),g.scores);
  assert.ok([...prior.keys()].every(step=>selected.some(r=>r.step===step)),'Lost prior observations');
  const replay=`replays/${g.id}.json`;write(join(root,replay),raw);
  const data=`data/${g.id}.json.gz`,payload={id:g.id,seed:g.seed,generation:g.generation??null,split:g.split,family:g.family,featureVersion:3,
    target:scores,finalMargin:g.scores[0]-g.scores[1],config:save.config,replay,sourceReplay:g.sourceReplay,sourceReplaySha256:sha(raw),ruleReplay:g.retainedSteps?'frozen-original-cpp':'current-cpp',states:selected};
  const zipped=gzipSync(JSON.stringify(payload));write(join(root,data),zipped);
  const row={id:g.id,seed:g.seed,generation:g.generation??null,split:g.split,family:g.family,target:scores,scores:g.scores,states:selected.length,sourceReplay:g.sourceReplay,
    sourceReplaySha256:sha(raw),replay,replaySha256:sha(raw),data,dataSha256:sha(zipped),macroStarts:18,openingStarts:6,firstOwnMoveStarts:2,
    draftRoots:selected.filter(r=>r.draftRoot).length,retainedStates:selected.filter(r=>r.retainedSample).length,addedStates:selected.filter(r=>!r.retainedSample).length};
  manifest.games.push(row);manifest.cppTransitions+=transitions;
  const c=manifest.counts[g.split]??={games:0,seeds:0,states:0,macroStarts:0,openingStarts:0,addedStates:0};c.games++;c.states+=row.states;c.macroStarts+=18;c.openingStarts+=6;c.addedStates+=row.addedStates;
  status.completed++;status.current={id:g.id,split:g.split,states:row.states};if(status.completed%25===0){flush();console.log(JSON.stringify({completed:status.completed,total:records.length,split:g.split}));}
 }
 for(const [split,c] of Object.entries(manifest.counts) as [string,any][]){c.seeds=new Set(manifest.games.filter((g:any)=>g.split===split).map((g:any)=>g.seed)).size;}
 write(join(root,'dataset-manifest.json'),JSON.stringify(manifest,null,2));status.status='extracted';status.counts=manifest.counts;status.finishedAt=new Date().toISOString();flush();console.log(JSON.stringify({status:status.status,counts:manifest.counts}));
}catch(e){status.status='extraction_failed';status.error=(e instanceof Error?e.message:String(e)).slice(0,300);status.finishedAt=new Date().toISOString();flush();throw e;}
