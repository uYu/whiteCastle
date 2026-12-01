// Audit existing data only: no new game generation and no changes to frozen data.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
const root=resolve(process.argv[2]??'outputs/uct-value-offline-20261107');
const sha=x=>createHash('sha256').update(x).digest('hex');
const manifestBytes=readFileSync(resolve(root,'dataset-manifest.json')),manifest=JSON.parse(manifestBytes);
const counts={games:0,gamesWithTrades:0,tradeActions:0,sampledStates:0,sampledBeforeTrade:0,sampledImmediatelyAfterTrade:0,
 sampledAfterTradeInTurn:0,sampledAfterTradeInResolve:0};
const perGame=[];
for(const game of manifest.games){
 const replayBytes=readFileSync(resolve(root,game.replay)),dataBytes=readFileSync(resolve(root,game.data));
 assert.equal(sha(replayBytes),game.replaySha256);assert.equal(sha(dataBytes),game.dataSha256);
 const replay=JSON.parse(replayBytes),data=JSON.parse(gunzipSync(dataBytes));
 const trades=replay.actions.filter(a=>a.type==='trade').length;
 const before=data.states.filter(s=>replay.actions[s.step]?.type==='trade').length;
 const after=data.states.filter(s=>replay.actions[s.step-1]?.type==='trade');
 const afterTurn=after.filter(s=>s.phase==='turn').length,afterResolve=after.filter(s=>s.phase==='resolve').length;
 counts.games++;counts.gamesWithTrades+=Number(trades>0);counts.tradeActions+=trades;counts.sampledStates+=data.states.length;
 counts.sampledBeforeTrade+=before;counts.sampledImmediatelyAfterTrade+=after.length;
 counts.sampledAfterTradeInTurn+=afterTurn;counts.sampledAfterTradeInResolve+=afterResolve;
 perGame.push({id:game.id,split:game.split,trades,sampledBeforeTrade:before,sampledImmediatelyAfterTrade:after.length,
  sampledAfterTradeInTurn:afterTurn,sampledAfterTradeInResolve:afterResolve});
}
const search={games:20,rootTradeEdges:0,visitedRootTradeEdges:0,noncachedSearchCallsWithTrade:0,returnedTradeCalls:0,allReturnedTradeCallsWithSameMacroContinuation:0,maxSpentBudgetMismatchMs:0,sources:[]};
for(const arm of ['uniform-control','policy-rollout'])for(let i=1;i<=10;i++){
 const path=resolve('outputs/uct-policy-rollout-20261107',arm,'games',`game-${i}.data.json.gz`),bytes=readFileSync(path);
 const data=JSON.parse(gunzipSync(bytes));search.sources.push({path,sha256:sha(bytes)});
 for(let j=0;j<data.decisions.length;j++){
  const d=data.decisions[j];if(d.controller!==arm)continue;
  const edges=d.roots.filter(e=>e.action.type==='trade');
  search.rootTradeEdges+=edges.length;search.visitedRootTradeEdges+=edges.filter(e=>e.visits>0).length;
  search.noncachedSearchCallsWithTrade+=Number(edges.length>0);
  if(d.action.type==='trade'){
   search.returnedTradeCalls++;
   const next=data.decisions[j+1],hereExecution=data.execution[j],nextExecution=data.execution[j+1];
   assert.ok(next&&next.controller===arm);assert.equal(hereExecution.macroId,nextExecution.macroId);
   const mismatch=Math.abs(next.spentBeforeMs-d.spentAfterMs);
   assert.ok(mismatch<1e-6);assert.ok(next.remainingBeforeMs<=d.remainingAfterMs+1e-6);
   search.allReturnedTradeCallsWithSameMacroContinuation++;search.maxSpentBudgetMismatchMs=Math.max(search.maxSpentBudgetMismatchMs,mismatch);
  }
 }
}
assert.equal(search.rootTradeEdges,search.visitedRootTradeEdges);
const report={status:'pass',scope:'Existing replay and stored C++ search trace audit; not a new match or training run',
 datasetSha256:sha(manifestBytes),counts,search,
 limitation:'One sample per dice macro does not guarantee paired pre/post-trade states or a policy target for every exchange. Frozen offline experiment remains unchanged.',perGame};
writeFileSync(resolve(root,'trade-audit.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({status:report.status,counts,search:{...search,sources:undefined}},null,2));
