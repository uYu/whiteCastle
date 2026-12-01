import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {proposalDecision} from './policy-search-proposals.ts';
const root=resolve(process.argv[2]),worker=Number(process.argv[3]??0),workers=Number(process.argv[4]??1);
const sha=x=>createHash('sha256').update(x).digest('hex'),key=x=>JSON.stringify(x);
const protocolBytes=readFileSync(resolve(root,'probe-protocol.json')),protocol=JSON.parse(protocolBytes);
const manifestBytes=readFileSync(resolve(root,'position-manifest.json')),manifest=JSON.parse(manifestBytes);
assert.equal(sha(manifestBytes),protocol.positionManifestSha256);
const bytes=readFileSync(resolve(root,'core/after.wasm'));assert.equal(sha(bytes),protocol.candidateSha256);
const positions=manifest.probes.filter(p=>p.arm==='heuristic-extra');assert.equal(positions.length,40);
assert.deepEqual(positions.map(p=>p.id),protocol.positionIds);
const referee=await instantiateCore(readFileSync(resolve(root,'frozen/strongest-legacy.wasm')));
const reveal=(a,b)=>a.rng!==b.rng||a.decks.some((d,i)=>d.length!==b.decks[i].length);
const out=resolve(root,'probe-positions');mkdirSync(out,{recursive:true});const rows=[];
for(const [index,p] of positions.entries()){
 if(index%workers!==worker)continue;
 const filename=resolve(out,p.id+'.json');
 if(existsSync(filename)){const saved=JSON.parse(readFileSync(filename));assert.equal(saved.protocolSha256,sha(protocolBytes));assert.equal(sha(readFileSync(resolve(out,saved.data))),saved.dataSha256);rows.push(saved);continue;}
 const a=proposalDecision(await instantiateCore(bytes),p.state,{mode:0,total:5000});
 const b=proposalDecision(await instantiateCore(bytes),p.state,{mode:1,total:5000});
 const stable=d=>d.pool.map(c=>({rootIndex:c.rootIndex,boundary:c.boundary,priority:c.priority,logit:c.logit,path:c.path}));
 assert.deepEqual(stable(a),stable(b));assert.deepEqual(a.originalIds,b.originalIds);assert.deepEqual(a.proposalIds,b.proposalIds);
 let witnesses=0;
 for(const d of [a,b]){
  assert.equal(d.selectedCount,d.legalRoots);assert.equal(d.comparedRoots,d.legalRoots);assert.equal(d.generationComplete,1);
  assert.ok(d.completeWorlds>0);assert.equal(d.fallback,0);assert.equal(d.inferenceCalls,d.poolCount);
  for(const c of d.pool){let s=p.state;for(const [j,action] of c.path.entries()){
   assert.ok(referee.actions(s).some(x=>key(x)===key(action)));const next=referee.advance(s,action);
   if(reveal(s,next))assert.equal(j,c.path.length-1);s=next;
  }}
 }
 a.pool.forEach((c,i)=>{if(c.visits&&b.pool[i].visits){assert.equal(c.firstOutcome,b.pool[i].firstOutcome);witnesses++;}});
 const old=JSON.parse(gunzipSync(readFileSync(resolve(root,'../policy-search-gap-20261106/positions',p.id+'.data.json.gz'))));
 const previous=old.oldChosenPrefix,originalKeys=new Set(a.pool.slice(0,a.originalPoolCount).map(c=>key(c.path))),unionKeys=new Set(a.pool.map(c=>key(c.path)));
 const data=p.id+'.data.json.gz',dataBytes=gzipSync(JSON.stringify({id:p.id,stateSha256:p.stateSha256,a,b}),{level:6});writeFileSync(resolve(out,data),dataBytes);
 const compact=d=>({action:d.action,elapsedMs:d.elapsedMs,legalRoots:d.legalRoots,selectedCount:d.selectedCount,poolCount:d.poolCount,
  originalPoolCount:d.originalPoolCount,completeWorlds:d.completeWorlds,rollouts:d.rollouts,proposalMs:d.proposalMs,
  proposalNodes:d.proposalNodes,proposalPlans:d.proposalPlans,proposalRoots:d.proposalRoots,usedProposalRoots:d.usedProposalRoots,
  appendedProposals:d.appendedProposals,chosenPoolId:d.chosenPoolId,chosenVisits:d.pool[d.chosenPoolId]?.visits});
 const row={id:p.id,round:p.round,turn:p.turn,seed:p.seed,candidateSeat:p.candidateSeat,kinds:p.kinds,protocolSha256:sha(protocolBytes),stateSha256:p.stateSha256,
  data,dataSha256:sha(dataBytes),commonFirstWorldWitnesses:witnesses,original:compact(a),proposal:compact(b),
  oldChosenInOriginalPool:originalKeys.has(key(previous)),oldChosenInUnion:unionKeys.has(key(previous)),sameAction:key(a.action)===key(b.action)};
 writeFileSync(filename,JSON.stringify(row,null,2)+'\n');rows.push(row);console.log(JSON.stringify({completed:true,worker,index,id:p.id,oldChosenInUnion:row.oldChosenInUnion,proposalRoots:b.proposalRoots}));
}
writeFileSync(resolve(root,`probe-results-worker-${worker}.json`),JSON.stringify({status:'complete',worker,workers,protocolSha256:sha(protocolBytes),rows},null,2)+'\n');
