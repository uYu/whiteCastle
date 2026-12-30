import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as eq} from 'node:util';
import {instantiateCore,Reader,decodeAction} from '../../../src/game/wasm/bridge.ts';
import {newGame} from '../../../src/game/engine.ts';
import {formatAction} from '../../../src/game/action-labels.ts';
import assert from 'node:assert/strict';
const root=resolve('outputs/robust-vs-5647a6f-5s-100-v1');
const load=f=>JSON.parse(readFileSync(join(root,f)));
const core=await instantiateCore(readFileSync(join(root,'after.wasm')));
const results=[];
function replay(state,flat,limit=Infinity){
 const r=new Reader(Float64Array.from(flat)),labels=[];
 let t=state;
 for(let j=0;j<Math.min(flat.length,limit);j+=5){
  const a=decodeAction(r);
  if(!core.actions(t).some(o=>eq(o,a)))return null;
  labels.push(formatAction(t,a).label);t=core.advance(t,a);
 }
 const {log,...out}=t;
 return {out,labels};
}
for (const row of load('plan-audit/alternative.json')){
 if (!row.n||row.ply===9)continue;
 const g=load('games/game-'+row.id+'.json'), r=load(g.replayPath);
 const m=g.moves.filter(x=>x.version==='after')[row.ply-1];
 let s=newGame(r.config);
 for(const a of r.actions.slice(0,m.firstStep))s=core.advance(s,a);
 const plus=replay(s,row.path);assert(plus);
 const {pool}=load('diagnostic/pool-'+row.id+'-'+row.ply+'.json');
 const exact=[],equiv=[],similar=[];
 const place=p=>{for(let i=0;i<p.length;i+=5)if(p[i]===1)return p.slice(i,i+5)};
 for(const [stage,rank,n,main,...p] of pool){
  const a=replay(s,p,row.truncated?row.path.length:Infinity);
  if(!a)continue;
  if(eq(plus.out,a.out))equiv.push(stage);
  if(eq(row.path,p.slice(0,row.path.length)))exact.push(stage);
  if(eq(place(p),place(row.path)))similar.push({stage,rank,n,main,label:a.labels.join(' → '),same:eq(plus.out,a.out)});
 }
 assert(exact.every(t=>equiv.includes(t)));
 results.push({id:row.id,ply:row.ply,exact,equiv,similar});
 if(Math.min(row.delta,row.deltaAlt)>0)console.log(row.id,row.ply,exact,equiv,similar.length);
}
writeFileSync(join(root,'diagnostic/equivalence.json'),JSON.stringify(results,null,1));
