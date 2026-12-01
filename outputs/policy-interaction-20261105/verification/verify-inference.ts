// Independent read-only comparison of an updated model JSON with its C++ Wasm.
// Run: node --experimental-strip-types outputs/policy-interaction-20261105/verification/verify-inference.ts
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {instantiateCore} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
import {policyCandidates} from '../../../scripts/policy-selfplay.ts';

const destination=dirname(fileURLToPath(import.meta.url)),root=resolve(destination,'..');
const generation='generation-0001';
const checkpoint=resolve(root,'checkpoints',generation),selfplay=resolve(root,'selfplay',generation);
const read=(file:string)=>JSON.parse(readFileSync(file,'utf8'));
const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const key=(value:unknown)=>JSON.stringify(value);
const modelBytes=readFileSync(resolve(checkpoint,'policy-model.json'));
const model=JSON.parse(modelBytes.toString()),manifest=read(resolve(checkpoint,'wasm-build.json'));
const updatedBytes=readFileSync(resolve(checkpoint,'after.wasm'));
const initialBytes=readFileSync(resolve(selfplay,'input-policy.wasm'));
assert.equal(sha(modelBytes),manifest.policyModelSha256);
assert.equal(sha(updatedBytes),manifest.wasmSha256);
assert.equal(model.policyVersion,2);assert.equal(model.head,'bilinear-tanh');assert.equal(model.scoreScale,8);
const updated=await instantiateCore(updatedBytes,()=>0);
const initial=await instantiateCore(initialBytes,()=>0);
const summary=read(resolve(selfplay,'summary.json'));
assert.equal(summary.games.length,10);
const records:any[]=[],games:any[]=[];
let maximumLogitError=0,maximumProbabilityError=0,candidateCount=0,legalRootCount=0;
let sumLogitError=0,sumProbabilityError=0,maximumAbsoluteLogit=0;
const logitTolerance=3e-5,probabilityTolerance=3e-6;

for(const game of summary.games) {
  const save=read(game.replay);
  const data=JSON.parse(gunzipSync(readFileSync(game.data)).toString());
  const atStep=new Map<number,any>(data.records.map((r:any)=>[r.step,r]));
  assert.equal(atStep.size,data.records.length);
  let state=newGame(save.config),checked=0,gameCandidates=0;
  for(let step=0;step<save.actions.length;step++) {
    const record=atStep.get(step);
    if(record) {
      const options={...data.sampling,totalMacroBudgetMs:2000,salt:0,
        temperature:record.softmaxTemperature,unitRandom:record.unitRandom};
      const before=policyCandidates(initial,state,options),after=policyCandidates(updated,state,options);
      assert.deepEqual(after.stateFeatures,before.stateFeatures);
      assert.deepEqual(after.stateFeatures,record.stateFeatures);
      assert.deepEqual(after.stateHash,before.stateHash);
      const prefixes=(reply:any)=>reply.candidates.map((c:any)=>({prefix:c.prefix,boundary:c.boundary,features:c.actionFeatures}));
      assert.deepEqual(prefixes(after),prefixes(before),'Model update changed candidate prefixes or features');
      const legal=updated.actions(state).map(key).sort();
      const represented=[...new Set(after.candidates.map(c=>key(c.prefix[0])))].sort();
      assert.deepEqual(represented,legal);
      assert.equal(after.legalRootCount,legal.length);assert.equal(after.representedRootCount,legal.length);
      assert.equal(after.elapsedMs,0);assert.equal(before.elapsedMs,0);
      // Compute the mathematical formula directly from the original JSON as
      // double precision arithmetic. No trainer or C++ forward helper is used.
      const s=model.b1.map((bias:number,j:number)=>Math.tanh(bias+after.stateFeatures.reduce((sum,[i,x])=>sum+x*model.ws[i][j],0)));
      const logits=after.candidates.map(candidate=>{
        const a=Array.from({length:16},(_,j)=>Math.tanh(candidate.actionFeatures.reduce((sum,[i,x])=>sum+x*model.wa[i][j],0)));
        return model.b2+model.scoreScale*s.reduce((sum:number,x:number,j:number)=>sum+model.w2[j]*x*a[j],0)/Math.sqrt(16);
      });
      assert.ok(logits.every(Number.isFinite));
      const maximum=Math.max(...logits),exponentials=logits.map(x=>Math.exp((x-maximum)/options.temperature));
      const normalizer=exponentials.reduce((a,b)=>a+b,0),probabilities=exponentials.map(x=>x/normalizer);
      const errors=after.candidates.map((candidate,index)=>({
        logit:Math.abs(candidate.logit-logits[index]),probability:Math.abs(candidate.probability-probabilities[index])}));
      const logitError=Math.max(...errors.map(e=>e.logit)),probabilityError=Math.max(...errors.map(e=>e.probability));
      assert.ok(logitError<=logitTolerance,`Logit discrepancy at ${game.seed}:${step}: ${logitError}`);
      assert.ok(probabilityError<=probabilityTolerance,`Probability discrepancy at ${game.seed}:${step}: ${probabilityError}`);
      maximumLogitError=Math.max(maximumLogitError,logitError);
      maximumProbabilityError=Math.max(maximumProbabilityError,probabilityError);
      sumLogitError+=errors.reduce((sum,e)=>sum+e.logit,0);
      sumProbabilityError+=errors.reduce((sum,e)=>sum+e.probability,0);
      maximumAbsoluteLogit=Math.max(maximumAbsoluteLogit,...after.candidates.map(c=>Math.abs(c.logit)));
      candidateCount+=after.candidates.length;gameCandidates+=after.candidates.length;legalRootCount+=legal.length;checked++;
      records.push({seed:game.seed,step,macroKind:record.macroKind,round:state.round,turn:state.turn,actor:state.actor,
        stateFeaturesSha256:sha(key(after.stateFeatures)),candidateInputsSha256:sha(key(prefixes(after))),
        candidates:after.candidates.length,legalRoots:legal.length,maxLogitAbsoluteError:logitError,
        maxProbabilityAbsoluteError:probabilityError});
    }
    state=updated.advance(state,save.actions[step]);
  }
  assert.equal(checked,data.records.length);
  assert.equal(state.phase,'over');
  assert.deepEqual(updated.scores(state),data.componentScores);
  games.push({seed:game.seed,checkedStates:checked,candidates:gameCandidates,
    replaySha256:sha(readFileSync(game.replay)),dataSha256:sha(readFileSync(game.data)),
    componentScores:data.componentScores,totalScores:data.scoreTotals});
}
const result={passed:true,scope:'Updated v2 JSON mathematical inference versus compiled C++ Wasm on all decision states of ten archived games',
  policyVersion:model.policyVersion,head:model.head,scoreScale:model.scoreScale,
  inputModelSha256:sha(readFileSync(resolve(selfplay,'input-policy-model.json'))),
  updatedModelSha256:sha(modelBytes),initialWasmSha256:sha(initialBytes),updatedWasmSha256:sha(updatedBytes),
  formula:'scoreScale * sum_j(w2_j * tanh(x @ ws + b1)_j * tanh(action @ wa)_j) / sqrt(16) + b2',
  referenceArithmetic:'Independent JavaScript double precision using original JSON weights, not float32-quantized C++ weights',
  generationOptions:{clock:'constant zero',salt:0,width:64,count:128,maxNodes:1000000000,totalMacroBudgetMs:2000},
  games:games.length,decisionStates:records.length,candidates:candidateCount,legalRoots:legalRootCount,
  unchangedCandidatePrefixesAndFeatures:true,unchangedPublicStateFeatures:true,allLegalRootsRepresented:true,
  maximumLogitAbsoluteError:maximumLogitError,meanLogitAbsoluteError:sumLogitError/candidateCount,
  maximumProbabilityAbsoluteError:maximumProbabilityError,meanProbabilityAbsoluteError:sumProbabilityError/candidateCount,
  maximumAbsoluteLogit,logitTolerance,probabilityTolerance,completedAt:new Date().toISOString(),gameDetails:games,records};
writeFileSync(resolve(destination,'updated-policy-inference.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,gameDetails:undefined,records:undefined},null,2));
