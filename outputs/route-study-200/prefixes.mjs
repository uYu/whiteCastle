import {newGame} from '../../src/game/engine.ts';
import {decodeAction,Reader,instantiateCore} from '../../src/game/wasm/bridge.ts';
import {formatAction} from '../../src/game/action-labels.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const core=await instantiateCore(readFileSync('die.wasm'));
const data={};
for(let p=0;p<8;++p){
 const jobs=new Map();
 for(const line of readFileSync(p+'.log','utf8').trim().split('\n')){
  const v=line.split(' ',27).map(Number);
  if(v[6]!==10||v[8]!==8)continue;
  const key=v[0]+'-'+v[1];
  if(!jobs.has(key))jobs.set(key,[]);
  jobs.get(key).push({j:v[2],k:v[4],path:line.split(' ').slice(27,27+5*v[25]).map(Number)});
 }
 for(const [key,list] of jobs){
   const [t,i]=key.split('-').map(Number);
   const dir='../baseline-opening-vs-5647a6f-'+(t===5?'5s':'10s-vs-5s')+'-100-v1/';
   const read=f=>JSON.parse(readFileSync(dir+f));
   const g=read('games/game-'+i+'.json'), r=read(g.replayPath), k=g.candidateSeat;
   const moves=g.moves.filter(a=>a.seat===k);
   const states=[newGame(r.config)];
   for(const a of r.actions)states.push(core.advance(states.at(-1),a));
   assert.deepEqual(core.scores(states.at(-1)),g.scores);
   for(const a of list){
    let start=states[moves[a.j-1].firstStep],x=start;
    const labels=[],reader=new Reader(Float64Array.from(a.path));
    while(reader.index<a.path.length){
      const op=decodeAction(reader);
      labels.push(formatAction(x,op).label);
      x=core.advance(x,op);
    }
    const q=x.players[k];
    const pts=core.scores(x)[k],strength=q.warriors.reduce((n,j)=>n+x.yards[j].value,0);
    data[key+'-'+a.j+'-'+a.k]={inside:q.courtiers.filter(c=>c.floor>0).length,strength,pts,labels};
   }
 }
}
writeFileSync('prefixes.json',JSON.stringify(data));
console.log(Object.keys(data).length);
