import {instantiateCore} from '../../src/game/wasm/bridge.ts';
import {newGame} from '../../src/game/engine.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const old='../stock-chain-vs-5647a6f-5s-100-v1/';
const read=p=>JSON.parse(readFileSync(old+p));
const bytes=readFileSync('after.wasm');
const fresh=await instantiateCore(bytes);
const previous=await instantiateCore(readFileSync(old+'after.wasm'));
let steps=0;
const start=[];
for(let id=1;id<=10;++id){
 const g=read('games/game-'+id+'.json'),r=read(g.replayPath);
 let s=newGame(r.config);
 for(const a of r.actions){
  if(id===1&&s.phase==='turn'&&!start[s.round])start[s.round]=structuredClone(s);
  const n=fresh.advance(s,a);
  assert.deepEqual(n,previous.advance(s,a));
  assert.deepEqual(fresh.scores(n),previous.scores(n));
  s=n; steps++;
 }
 assert.deepEqual(fresh.scores(s),g.scores);
}
console.log('10 archives,',steps,'transitions and all seven score components identical');
for(let round=1;round<=3;round++) {
 const s=start[round];
 const choose=async buf=>{
  let time=0;
  const ai=await instantiateCore(buf,()=>time+=.009);
  const result=ai.choose(s);
  assert.equal(result.diagnostics.remainingMs,5000);
  return result;
 };
 const decision=await choose(bytes);
 if(round===3)assert.deepEqual(decision,await choose(readFileSync(old+'after.wasm')));
 console.log('Round',round,'verified',decision.diagnostics.comparedRoots,'root choices');
}
