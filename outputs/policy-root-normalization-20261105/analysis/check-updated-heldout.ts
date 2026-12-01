// Read-only inference on the frozen old 33 validation positions; no new games.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {instantiateCore,encodeAction} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
import {policyCandidates} from '../../../scripts/policy-selfplay.ts';
import {probeSampling} from '../../../scripts/prepare-policy-learning-probe.ts';

const folder=dirname(fileURLToPath(import.meta.url)),root=resolve(folder,'..');
const read=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
const sha=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');
const fixturePath=resolve(root,'../policy-generalization-20261105/fixtures/fixtures.json');
const fixture=read(fixturePath),fixtureFolder=dirname(fixturePath);
const referee=await instantiateCore(readFileSync(resolve(fixtureFolder,fixture.refereeCore.path)),()=>0);
const corePaths={flatUpdated:resolve(root,'control/checkpoints/generation-0001/after.wasm'),
  rootUpdated:resolve(root,'candidate/checkpoints/generation-0001/after.wasm')};
const cores=Object.fromEntries(await Promise.all(Object.entries(corePaths).map(async([name,path])=>[name,await instantiateCore(readFileSync(path),()=>0)])));
const endpoint=read(resolve(root,'../policy-endpoint-dedup-20261105/verification/report.json'));
const endpointRows=new Map(endpoint.rows.map((row:any)=>[row.seed,row]));
const rootKey=(candidate:any)=>JSON.stringify(encodeAction(candidate.prefix[0]));
const entropy=(p:number[])=>-p.reduce((sum,x)=>sum+(x>0?x*Math.log(x):0),0);
function measure(candidates:any[],probabilities:number[],labels:any[]) {
  const groups=new Map<string,number>();candidates.forEach((c,i)=>groups.set(rootKey(c),(groups.get(rootKey(c))??0)+probabilities[i]));
  const masses=[...groups.values()],terminalMass=probabilities.reduce((sum,p,i)=>sum+(labels[i]?p:0),0);
  assert.ok(terminalMass>0);
  const margin=probabilities.reduce((sum,p,i)=>sum+(labels[i]?p*labels[i].margin:0),0)/terminalMass;
  const best=Math.max(...labels.filter(Boolean).map(label=>label.margin));
  return {terminalMass,conditionalExpectedMargin:margin,conditionalExpectedRegret:best-margin,
    candidateEntropy:entropy(probabilities),rootEntropy:entropy(masses),rootNormalizedEntropy:masses.length>1?entropy(masses)/Math.log(masses.length):1,
    rootMasses:masses};
}
const rows:any[]=[];
for(const scenario of fixture.scenarios.filter((s:any)=>s.split==='validation')) {
  const raw=readFileSync(resolve(fixtureFolder,scenario.replay));assert.equal(createHash('sha256').update(raw).digest('hex'),scenario.replaySha256);
  const save=JSON.parse(raw.toString());let state=newGame(save.config);
  for(const action of save.actions.slice(0,scenario.step))state=referee.advance(state,action);
  const old=JSON.parse(gunzipSync(readFileSync(resolve(root,'verification/states',`state-${scenario.seed}.json.gz`))).toString());
  const labels=old.candidates.map((c:any)=>c.label),flatOld=old.candidates.map((c:any)=>c.flatProbability),rootOld=old.candidates.map((c:any)=>c.normalizedProbability);
  const row:any={seed:scenario.seed,split:'validation',flatBefore:measure(old.candidates,flatOld,labels),rootBefore:measure(old.candidates,rootOld,labels)};
  const prior:any=endpointRows.get(scenario.seed);assert.ok(prior);
  row.prefixFlatGen3={terminalMass:prior.before.terminalMass,conditionalExpectedMargin:prior.before.terminalConditionalExpectedMargin,
    conditionalExpectedRegret:prior.before.terminalConditionalExpectedRegretCommonBest};
  for(const [name,core] of Object.entries(cores)) {
    const reply=policyCandidates(core,state,{...probeSampling,salt:scenario.seed});
    assert.deepEqual(reply.candidates.map(c=>({prefix:c.prefix,boundary:c.boundary})),old.candidates.map((c:any)=>({prefix:c.prefix,boundary:c.boundary})), 'Weights must not change the frozen candidate pool');
    const probabilities=reply.candidates.map(c=>c.probability);row[name]=measure(reply.candidates,probabilities,labels);
    const oldProb=name==='flatUpdated'?flatOld:rootOld,oldMetric=name==='flatUpdated'?row.flatBefore:row.rootBefore;
    row[name].candidateKLOldToNew=oldProb.reduce((sum:number,p:number,i:number)=>sum+p*Math.log(p/probabilities[i]),0);
    row[name].rootKLOldToNew=oldMetric.rootMasses.reduce((sum:number,p:number,i:number)=>sum+p*Math.log(p/row[name].rootMasses[i]),0);
  }
  rows.push(row);
}
assert.equal(rows.length,33);
const keys=['terminalMass','conditionalExpectedMargin','conditionalExpectedRegret','candidateEntropy','rootEntropy','rootNormalizedEntropy','candidateKLOldToNew','rootKLOldToNew'];
const means=Object.fromEntries(['prefixFlatGen3','flatBefore','flatUpdated','rootBefore','rootUpdated'].map(name=>[name,Object.fromEntries(keys.filter(key=>rows[0][name][key]!==undefined).map(key=>[key,rows.reduce((sum,row)=>sum+row[name][key],0)/rows.length]))]));
const result={scope:'Fixed old33 terminal conditional diagnostics; no full-game strength or model-selection significance claim',
  positions:33,oldValidationNotUsedInCurrentActorUpdates:true,candidatePoolsUnchangedBeforeAfter:true,fixtureSha256:sha(fixturePath),
  coreSha256:Object.fromEntries(Object.entries(corePaths).map(([name,path])=>[name,sha(path)])),analysisSourceSha256:sha(fileURLToPath(import.meta.url)),
  means,rows,limitations:['Chance and partial candidates retain probability but have no terminal label; conditional regret is not total return',
    'The prefix-v1 candidate pool differs from the endpoint pool; its cross-mode conditional diagnostic is only auxiliary',
    'Candidate entropy regularization is unchanged and can favor larger root groups','These fixed diagnostic observations are not new full games']};
writeFileSync(resolve(folder,'updated-heldout-33.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({positions:33,means}));
