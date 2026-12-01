// Follow a recorded legal prefix in the identical world, then use the common fixed actors.
import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {instantiateCore,Codec,Reader,decodeAction} from '../src/game/wasm/bridge.ts';
const out='outputs/opening-ranking-20261119/cross39',src='outputs/opening-select-value-20261118';
const core=await instantiateCore(read('outputs/opening-prefix-paired-20261118/probe.wasm'));
const root=JSON.parse(read(src+'/roots/case-39.json')).state;
const ref=await instantiateCore(read(src+'/cores/audit.wasm'));
const rows=JSON.parse(read(out+'/summary.json'));
const sig=(s,p)=>{const x=s.players[p];return x.courtiers.length+x.gardeners.length+x.warriors.length+x.courtiers.reduce((v,c)=>v+c.floor,0);};
const probes=[];
for(const {salt} of rows){
 const obj=JSON.parse(read(out+'/world-'+salt+'.json'));
 for(const mode of ['first-atomic','first-complete']){
  let s=root;
  if(salt!=='archive'){
   const codec=new Codec(root),input=codec.encode();input.push(salt,0);
   new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
   const n=core.exports.run(7,input.length,1);assert(n>0);s=codec.decode(new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice()));
  }
  const first=obj.changed.moves[0];
  assert.equal(first.actor,0);assert.equal(obj.firstDifference.step,first.start);
  const cap=mode==='first-atomic'?first.start+1:first.end;
  let queue=obj.changed.steps.slice(0,cap).map(x=>x.action),move=null;
  const moves=[],actions=[];
  while(s.round===1){
   if(s.phase==='turn'&&!move){move={turn:s.turn,actor:s.actor,start:actions.length,base:sig(s,s.actor)};moves.push(move);}
   let a=queue.shift();
   if(!a&&s.phase==='round')a={type:'next'};
   if(!a){const r=core.run(s,8,undefined,move&&move.actor===0&&move.base===sig(s,0)?2:1).reader;queue=Array.from({length:r.n()},()=>decodeAction(r));a=queue.shift();}
   assert(a);actions.push(a);const next=ref.advance(s,a);assert.deepEqual(core.advance(s,a),next);
   if(move&&(next.turn!==move.turn||next.phase==='round'||next.round>1)){move.main=sig(next,move.actor)>move.base;move=null;}
   s=next;
  }
  assert.equal(moves.length,6);assert.equal(s.round,2);assert.equal(s.pending.length,0);
  probes.push({salt,mode,forcedPrefixLength:cap,main:moves.filter(m=>m.actor===0).map(m=>m.main),scores:ref.scores(s),actions});
 }
}
write(out+'/first-move-ablation.json',JSON.stringify(probes,null,2));
console.log(probes.reduce((a,p)=>(a[p.mode]=(a[p.mode]||0)+Number(p.main.every(Boolean)),a),{}));
