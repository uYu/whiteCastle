import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {resolve,join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec,CAP} from '../src/game/wasm/bridge.ts';
import {newGame} from '../src/game/engine.ts';
import {offlineFeatures} from './uct-value-offline.ts';
import {layerCall} from './opening-layer-abi.ts';
import type {Game} from '../src/game/types.ts';
const root=resolve(process.argv[2]??'outputs/completed-chain-policy-20261116'),source='outputs/mcts-optimized-vs-yesterday-20261113-10s/match';
const model=JSON.parse(read(join(root,'model.json'),'utf8')),manifest=JSON.parse(read(join(root,'dataset-manifest.json'),'utf8')),metrics=JSON.parse(read(join(root,'metrics.json'),'utf8')),predictions=JSON.parse(read(join(root,'predictions.json'),'utf8'));
assert.equal(model.objective,'conditional-completed-chain-policy-v1');assert.equal(model.valueModelCompatible,false);assert.equal(model.outputUnit,'logit');assert.equal(model.currentScoreResidual,false);
const core=await instantiateCore(read(join(root,'policy-core/completed-chain-policy.wasm'))),refs:any={};for(const arm of ['new','old'])refs[arm]=await instantiateCore(read(join(source,'cores',arm+'.wasm')));
const rows=new Map<string,any>(predictions.splits.test.map((r:any)=>[r.key,r]));
const report:any={status:'running',games:0,roots:0,candidateClasses:0,actualReplayTransitions:0,candidateReplayTransitions:0,maxCenteredLogitError:0,terminalChecks:0,blockedPolicyChecks:0,phaseCounts:{},newCompleteGames:0,newTrainingRuns:1};
function score(s:Game){const {r}=layerCall(core,s,41);assert.equal(r.n(),1);const kind=r.n(),score0=r.n(),score1=r.n(),calls=r.n();assert.equal(score1,-score0);assert.equal(r.index,r.values.length);return {kind,score0,score1,calls};}
function rejected(s:Game,op:number,extra:number[]=[]){const values=new Codec(s).encode();values.push(...extra);assert.ok(values.length<=CAP);new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),values.length).set(values);return core.exports.run(op,values.length,1);}
for(const g of manifest.games.filter((g:any)=>g.split==='test')){
 const d=JSON.parse(gunzipSync(read(join(root,g.path))).toString()),save=JSON.parse(read(join(root,g.replay),'utf8')),byStep=new Map<number,any>(d.roots.map((r:any)=>[r.step,r]));let s=newGame(save.config);
 for(const [step,a] of save.actions.entries()){
  if(byStep.has(step)){
   const r=byStep.get(step);
   if(r.fitEligible){
    const ref=refs[r.controller],cache=new Map<string,Game>([['',s]]),values=[];
    for(const c of r.classes){
     let end=s,key='';for(const action of r.branches[c.representative].path){key+=JSON.stringify(action)+'|';if(cache.has(key))end=cache.get(key)!;else{const n=ref.advance(end,action);assert.deepEqual(core.advance(end,action),n,'Rank head cannot change C++ transitions');end=n;cache.set(key,end);report.candidateReplayTransitions++;}}
     const f=offlineFeatures(core,end),ordered=r.actor===0?f.features:[f.features[1],f.features[0]];assert.deepEqual(ordered,c.features,'C++ public encoder parity');
     const v=score(end);assert.equal(v.kind,0);assert.equal(v.calls,2);values.push(r.actor===0?v.score0:v.score1);report.candidateClasses++;report.phaseCounts[end.phase]=(report.phaseCounts[end.phase]??0)+1;
    }
    const expected=rows.get(r.key);assert.ok(expected);const max=Math.max(...values);
    values.forEach((v,i)=>{const error=Math.abs(v-max-expected.logits[i]);report.maxCenteredLogitError=Math.max(report.maxCenteredLogitError,error);assert.ok(error<1e-4,'Relative policy-logit parity');});
    const target=expected.modelClass;assert.equal(values.indexOf(Math.max(...values)),target,'Policy argmax parity');report.roots++;
    if(!metrics.retrospectiveImitationGatePassed&&!report.blockedPolicyChecks){const path=r.branches[r.classes[0].representative].path;
     const {encodeAction}=await import('../src/game/wasm/bridge.ts');assert.equal(rejected(s,40,[1,1,path.length,...path.flatMap(encodeAction)]),-9,'Unqualified rollout mode must fail closed');assert.equal(rejected(s,13),-1);report.blockedPolicyChecks++;}
   }
  }
  const arm=s.actor===g.newSeat?'new':'old';s=refs[arm].advance(s,a);report.actualReplayTransitions++;
 }
 assert.equal(s.phase,'over');assert.deepEqual(refs.new.scores(s),g.scores);const terminal=score(s);assert.equal(terminal.kind,1);assert.equal(terminal.calls,0);assert.equal(terminal.score0,g.totals[0]-g.totals[1]);report.terminalChecks++;report.games++;
}
assert.equal(report.games,10);assert.equal(report.roots,170);if(!metrics.retrospectiveImitationGatePassed)assert.equal(report.blockedPolicyChecks,1);
report.status='passed';report.modelSha256=createHash('sha256').update(read(join(root,'model.json'))).digest('hex');
write(join(root,'cpp-checks.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
