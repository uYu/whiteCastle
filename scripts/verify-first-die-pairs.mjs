import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {instantiateCore} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {newGame} from '../src/game/engine.ts';
const root='outputs/first-die-match-20261119',json=p=>JSON.parse(readFileSync(root+'/'+p));
const bytes=readFileSync('outputs/opening-link-match-20261117-10s/cores/old.wasm'),core=await instantiateCore(bytes);
const p=json('match-protocol.json');
const digest=v=>createHash('sha256').update(v).digest('hex');
assert.equal(digest(bytes),p.opponent);
assert.equal(digest(readFileSync(root+'/match-b.wasm')),p.review.bWasmSha256);
const rows=[],comparisons=[];
for(const seed of p.seeds){
 const snap=json('pairs/'+seed+'.json');const fork=snap.actions.length;
 for(const arm of ['A','B']){
  const name=seed+'-'+arm,d=json('games/'+name+'.json'),replay=json('replays/'+name+'.json');
  assert.deepEqual(replay,d.replay);
  assert.deepEqual(replay.actions.slice(0,fork),snap.actions);
  const times=d.moves.map(m=>m.coreMs);assert(Math.max(...times)<=10100);
  let s=newGame(replay.config);
  for(const [i,a] of replay.actions.entries()){
   if(i===fork)assert.equal(digest(JSON.stringify(s)),snap.hash);
   const next=core.advance(s,a);
   if(next.round===2&&s.round===1)assert.deepEqual(core.scores(next),d.opening);
   s=next;
  }
  assert.equal(s.phase,'over');assert.deepEqual(core.scores(s),d.scores);
  assert.equal(replay.actions.filter(a=>a.type==='place').length,18);
  const r=d.rootInfo;
  if(arm==='B'){
   assert(r.sets>0);
   const winner=r.rows[r.after];assert.equal(winner.trials,r.sets);
   assert(r.rows.every(x=>x.success<=winner.success));
  }
  rows.push({seed,arm,actions:replay.actions.length,maxMacroMs:Math.max(...times),sets:r.sets,reranked:r.after!==r.before});
 }
 const a=json('games/'+seed+'-A.json'),b=json('games/'+seed+'-B.json');
 assert.deepEqual(a.diceByRound,b.diceByRound);
 const split=a.replay.actions.findIndex((x,i)=>JSON.stringify(x)!==JSON.stringify(b.replay.actions[i]));
 let divergence=null;
 if(split>=0){
  const s=a.replay.actions.slice(0,split).reduce((s,act)=>core.advance(s,act),newGame(a.replay.config));
  divergence={step:split,round:s.round,turn:s.turn,seat:s.actor,a:formatAction(s,a.replay.actions[split]).label,b:formatAction(s,b.replay.actions[split]).label};
 }
 const r=b.rootInfo;const reps=r.rows.filter(x=>x.trials>0);
 comparisons.push({seed,marginBminusA:b.margin-a.margin,divergence,worlds:r.sets,represented:reps.length,representedBest:reps.filter(x=>x.success===r.rows[r.after].success).length,
  unreviewedWinner:r.before,reviewedWinner:r.after,winCountBefore:r.rows[r.before].success,winCountAfter:r.rows[r.after].success});

}
const res={games:rows.length,completeActions:rows.length*18,comparisons,rows};
writeFileSync(root+'/verification.json',JSON.stringify(res,null,2));console.log(JSON.stringify(res));
