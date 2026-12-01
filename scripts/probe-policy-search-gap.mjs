import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {pairedDecision} from './policy-search-paired.ts';
import {legacySearchDiagnostics} from './legacy-search-diagnostics.ts';

const root=resolve(process.argv[2]),worker=Number(process.argv[3]??0),workers=Number(process.argv[4]??1);
assert.ok(worker>=0&&worker<workers);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),key=x=>JSON.stringify(x);
const manifestBytes=readFileSync(resolve(root,'position-manifest.json')),manifest=JSON.parse(manifestBytes);
const protocolBytes=readFileSync(resolve(root,'probe-protocol.json')),protocol=JSON.parse(protocolBytes);
assert.equal(sha(manifestBytes),protocol.positionManifestSha256);
const oldBytes=readFileSync(resolve(root,'legacy-core/after.wasm'));
const newBytes=readFileSync(resolve(root,'paired-core/after.wasm'));
const refereeBytes=readFileSync(resolve(root,'referee.wasm'));
assert.equal(sha(oldBytes),protocol.legacyDiagnosticSha256);assert.equal(sha(newBytes),protocol.pairedSha256);
assert.equal(sha(refereeBytes),'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
const positions=manifest.probes.filter(p=>p.arm==='heuristic-extra');
assert.equal(positions.length,40);assert.deepEqual(positions.map(p=>p.id),protocol.positionIds);
const referee=await instantiateCore(refereeBytes);
const reveal=(a,b)=>a.rng!==b.rng||a.decks.some((deck,i)=>deck.length!==b.decks[i].length);
function publicPrefix(state,path){
  const prefix=[];let s=state;
  for(const action of path){
    assert.ok(referee.actions(s).some(a=>key(a)===key(action)),'Legacy prefix illegal before its first reveal');
    const after=referee.advance(s,action);prefix.push(action);
    if(reveal(s,after)||after.round!==state.round||after.turn!==state.turn||after.phase==='over'||after.phase==='round')break;
    s=after;
  }
  assert.ok(prefix.length);return prefix;
}
const out=resolve(root,'positions');mkdirSync(out,{recursive:true});const rows=[];
for(const [index,p] of positions.entries()){
  if(index%workers!==worker)continue;
  assert.equal(sha(key(p.state)),p.stateSha256);
  const path=resolve(out,p.id+'.json');
  if(existsSync(path)){
    const saved=JSON.parse(readFileSync(path));assert.equal(saved.protocolSha256,sha(protocolBytes));assert.equal(saved.stateSha256,p.stateSha256);
    assert.equal(sha(readFileSync(resolve(out,saved.data))),saved.dataSha256);rows.push(saved);continue;
  }
  const [old,single,double]=await Promise.all([instantiateCore(oldBytes),instantiateCore(newBytes),instantiateCore(newBytes)]);
  const legacy=legacySearchDiagnostics(old,p.state,{clockTrace:true});
  const one=pairedDecision(single,p.state,{total:5000,mode:0,width:128,count:256,extrasPerRoot:0});
  const two=pairedDecision(double,p.state,{total:5000,mode:0,width:128,count:256,extrasPerRoot:1});
  const stable=c=>({rootIndex:c.rootIndex,boundary:c.boundary,priority:c.priority,logit:c.logit,path:c.path});
  assert.deepEqual(one.pool.map(stable),two.pool.map(stable),'Thinning changed the generated pool');
  assert.deepEqual(one.roots.map(r=>r.baselinePoolId),two.roots.map(r=>r.baselinePoolId));
  for(const d of [one,two]){
    assert.ok(referee.actions(p.state).some(a=>key(a)===key(d.action)));
    assert.equal(d.generationComplete,1);assert.equal(d.comparedRoots,d.legalRoots);assert.ok(d.completeWorlds>0);
    assert.equal(d.fallback,0);assert.ok(d.elapsedMs<5000);
    assert.ok(d.pool.filter(c=>c.active).every(c=>c.visits===d.completeWorlds));
  }
  let witnesses=0;
  one.pool.forEach((c,i)=>{if(c.visits&&two.pool[i].visits){assert.equal(c.firstOutcome,two.pool[i].firstOutcome);witnesses++;}});
  const oldPrefixes=legacy.candidates.map(c=>publicPrefix(p.state,c.path));
  const chosen=legacy.candidates.findIndex(c=>c.chosen),poolKeys=new Map(two.pool.map((c,i)=>[key(c.path),i]));
  const oldChosenPrefix=chosen>=0?oldPrefixes[chosen]:[legacy.action];
  const chosenPoolId=poolKeys.get(key(oldChosenPrefix))??-1;
  const common=d=>({action:d.action,elapsedMs:d.elapsedMs,nodes:d.nodes,poolCount:d.poolCount,legalRoots:d.legalRoots,
    selectedCount:d.selectedCount,activeCount:d.activeCount,completeWorlds:d.completeWorlds,rollouts:d.rollouts,
    generationMs:d.generationMs,inferenceMs:d.inferenceMs,rolloutMs:d.rolloutMs,generationComplete:d.generationComplete,
    chosenPoolId:d.chosenPoolId,chosenVisits:d.pool[d.chosenPoolId]?.visits,chosenRole:d.pool[d.chosenPoolId]?.selectionRole});
  const data=p.id+'.data.json.gz',dataBytes=gzipSync(JSON.stringify({positionId:p.id,stateSha256:p.stateSha256,legacy,one,two,oldPrefixes,oldChosenPrefix}),{level:6});
  writeFileSync(resolve(out,data),dataBytes);
  const row={id:p.id,sourceId:p.sourceId,seed:p.seed,candidateSeat:p.candidateSeat,round:p.round,turn:p.turn,kinds:p.kinds,
    stateSha256:p.stateSha256,protocolSha256:sha(protocolBytes),data,dataSha256:sha(dataBytes),commonFirstWorldWitnesses:witnesses,
    legacy:{action:legacy.action,elapsedMs:legacy.elapsedMs,nodes:legacy.nodes,candidateCount:legacy.candidateCount,
      coveredRoots:legacy.coveredRoots,legalRoots:legacy.legalRoots,completeWorlds:legacy.completeWorlds,
      activeCount:legacy.activeCount,generationMs:legacy.generationMs,rolloutMs:legacy.rolloutMs,reason:legacy.reason,
      generationNodes:legacy.generationNodes,completedRollouts:legacy.completedRollouts,chosenIndex:chosen,
      chosenPrefixInPool:chosenPoolId>=0,chosenPrefixPoolId:chosenPoolId,
      chosenPrefixInOne:chosenPoolId>=0&&one.pool[chosenPoolId].selectionRole>0,
      chosenPrefixInTwo:chosenPoolId>=0&&two.pool[chosenPoolId].selectionRole>0,
      allPrefixPoolRecall:oldPrefixes.filter(path=>poolKeys.has(key(path))).length,
      distinctPublicPrefixes:new Set(oldPrefixes.map(key)).size},
    one:common(one),two:common(two),sameActionOneLegacy:key(one.action)===key(legacy.action),
    sameActionTwoLegacy:key(two.action)===key(legacy.action),sameActionOneTwo:key(one.action)===key(two.action)};
  writeFileSync(path,JSON.stringify(row,null,2)+'\n');rows.push(row);
  console.log(JSON.stringify({completed:true,index,worker,id:p.id,round:p.round,worlds:[legacy.completeWorlds,one.completeWorlds,two.completeWorlds],selected:[legacy.candidateCount,one.selectedCount,two.selectedCount],chosenPrefixInPool:row.legacy.chosenPrefixInPool}));
}
writeFileSync(resolve(root,`probe-results-worker-${worker}.json`),JSON.stringify({status:'complete',worker,workers,protocolSha256:sha(protocolBytes),rows},null,2)+'\n');
