import {readFileSync,writeFileSync} from 'node:fs';
import {decodeAction,Reader,instantiateCore} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
import {formatAction} from '../../../src/game/action-labels.ts';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
const archives=['../../pooled-stock-chain-vs-5647a6f-5s-100-v1/','../'];
const out=[];
for(const [v,d] of archives.entries()){
 const read=f=>JSON.parse(readFileSync(d+f));
 const core=await instantiateCore(readFileSync(d+'after.wasm'));
 for(const row of read('plan-audit/alternative.json')){
  let {id,ply,seat,path}=row;
  const g=read('games/game-'+id+'.json'),r=read(g.replayPath),mine=g.moves.filter(m=>m.seat===seat),m=mine[ply-1],next=mine[ply];
  let s=newGame(r.config);
  for(const a of r.actions.slice(0,m.firstStep))s=core.advance(s,a);
  const snapshot=t=>({score:core.scores(t)[seat],res:['food','iron','pearl','coin','seal'].map(k=>t.players[seat][k]),dice:Object.values(t.bridges).map(z=>z.map(x=>x.value))});
  const actual=r.actions.slice(m.firstStep,m.endStep), nextPath=next?r.actions.slice(next.firstStep,next.endStep):[];
  const reader=new Reader(Float64Array.from(path)),alt=Array.from({length:path.length/5},()=>decodeAction(reader));
  let t=s, steps=[];
  for(const a of alt){
   assert(core.actions(t).some(b=>isDeepStrictEqual(a,b)));
   let l=formatAction(t,a).label;
   t=core.advance(t,a);steps.push([l,snapshot(t)]);
  }
  let q=s;
  for(const a of actual)q=core.advance(q,a);
  let prev=next?g.moves.slice(g.moves.indexOf(m)+1,g.moves.indexOf(next)):[];
  let opp=prev.map(m=>({path:m.labels,projection:m.projection}));
  out.push({b:v?10:5,n:id,i:ply,begin:snapshot(s),end:snapshot(q),after:snapshot(t),steps,alt,actual,nextPath,opp});
 }
}
writeFileSync('effects.json',JSON.stringify(out));
