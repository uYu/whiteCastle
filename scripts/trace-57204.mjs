import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {instantiateCore,Codec,decodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {newGame} from '../src/game/engine.ts';
const base='outputs/plain-15v10-20261119',out='outputs/search-57204-20261119';
const json=p=>JSON.parse(fs.readFileSync(p)),save=(name,d)=>fs.writeFileSync(out+'/'+name+'.json',JSON.stringify(d)),hash=x=>createHash('sha256').update(x).digest('hex');
const ref=await instantiateCore(fs.readFileSync('src/game/wasm/white-castle.wasm'));
const wasm=fs.readFileSync(out+'/trace.wasm'),core=await instantiateCore(wasm);
const runs=[7,8].map(i=>({game:i,replay:json(base+'/replays/'+i+'.json'),record:json(base+'/games/'+i+'.json')}));
const split=runs[0].replay.actions.findIndex((a,i)=>JSON.stringify(a)!==JSON.stringify(runs[1].replay.actions[i]));
assert.equal(split,23);
const states=runs.map(({replay})=>replay.actions.slice(0,split).reduce((s,a)=>ref.advance(s,a),newGame(replay.config)));
assert.deepEqual(states[0],states[1]);const s=states[0];assert.equal(s.phase,'turn');
const original=runs.map(({record,replay,game})=>{
 const d=record.decisions.find(x=>x.step===split),length=d.planLength;
 const path=replay.actions.slice(split,split+length),labels=record.moves.find(m=>m.first===split).labels;
 assert(record.decisions.filter(x=>x.step>split&&x.step<split+length).every(x=>x.cacheHit===1));
 return {game,budget:record.longSeat===s.actor?15:10,worlds:d.worlds,candidates:d.candidates,allowanceMs:d.allowanceMs,path,labels};
});
const heldBase=1000001,allWorlds=512,selectedWorlds=2048;
save('protocol',{split,seed:s.seed,actor:s.actor,round:s.round,turn:s.turn,fenHash:hash(JSON.stringify(s)),wasmHash:hash(wasm),original,
 allWorlds,selectedWorlds,heldBase,heldSalt:'uint32((1000001+j)*0x85ebca6b)',scope:'same-policy held-out paired returns, all candidates for elimination audit, then equal additional samples for archived and snapshot winners. No match simulation recorded as a game.'});
assert.equal(core.exports.set_search_budget_ms(15000),0);
const r=core.run(s,5).reader;
const chosen=decodeAction(r),nodes=r.n(),allowance=r.n(),reason=r.n();
const arr=(n,fn)=>Array.from({length:n},fn);
const pool=arr(r.n(),(_,id)=>{
 const salt=r.n(),path=arr(r.n(),()=>decodeAction(r)),outcomes=arr(r.n(),()=>r.n());
 return {id,salt,path,label:formatAction(s,path[0]).label,outcomes};
});
const stamps=arr(r.n(),(_,i)=>({world:i+1,ms:r.n(),best:r.n(),active:arr(r.n(),()=>r.n())}));
assert.equal(r.index,r.values.length);assert(stamps.length>0);assert.deepEqual(chosen,pool[stamps.at(-1).best].path[0]);
for(const archived of original){
 const same=pool.filter(c=>JSON.stringify(c.path)===JSON.stringify(archived.path));assert.equal(same.length,1,'archived path must match in full');archived.id=same[0].id;
}
const snap=ms=>stamps.findLast(w=>w.ms<=ms);
const snapshots=Object.fromEntries([['budget10',snap(9400)],['wall10',snap(10000)],['budget15',stamps.at(-1)],['wall15',snap(15000)]]);
for(const a of original)if(stamps.length>=a.worlds)snapshots['archive'+a.worlds]=stamps[a.worlds-1];
assert.equal(allowance,14400);assert(stamps.at(-1).ms<15000);
save('search',{original,allowance,reason,nodes,chosen,pool,stamps,snapshots});
const focus=new Set([...Object.values(snapshots).map(x=>x.best),...original.map(o=>o.id)]);
console.log('trace',pool.length,stamps.length,original.map(a=>a.id),Object.fromEntries(Object.entries(snapshots).map(([k,w])=>[k,[w.world,w.best]])));
const encoded=new Codec(s).encode(),inputLength=encoded.length+2;
const exp=core.exports;
function evaluate(id,salt){
 const input=new Float64Array(exp.memory.buffer,exp.input_ptr(),inputLength);input.set(encoded);input[encoded.length]=id;input[encoded.length+1]=salt;
 assert.equal(exp.run(6,inputLength,1),15);
 const a=Array.from(new Float64Array(exp.memory.buffer,exp.output_ptr(),15));
 return a;
}
const sum=x=>x.reduce((a,b)=>a+b,0);
const objective=a=>{const v=sum(a.slice(0,7))-sum(a.slice(7,14));return v|| (a[14]?.25:-.25);};
let checks=0;for(const c of pool)for(let j=0;j<Math.min(6,c.outcomes.length);j++){
 const scores=evaluate(c.id,Math.imul(j+1,0x85ebca6b)>>>0);assert.equal(objective(scores),c.outcomes[j]);checks++;
}
const fd=fs.openSync(out+'/heldout.jsonl','w');
for(let j=0;j<selectedWorlds;j++){
 const salt=Math.imul(heldBase+j,0x85ebca6b)>>>0;
 const samples={};
 for(const c of pool)if(j<allWorlds||focus.has(c.id))samples[c.id]=evaluate(c.id,salt);
 fs.writeSync(fd,JSON.stringify({j,salt,samples})+'\n');
 if((j+1)%256===0)console.log('evaluated',j+1);
}
fs.closeSync(fd);save('checks',{originalSampleMatches:checks,candidateCount:pool.length,counts:pool.map(c=>focus.has(c.id)?selectedWorlds:allWorlds),focus:[...focus]});
