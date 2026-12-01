import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {Codec,Reader,decodeAction,instantiateCore} from '../src/game/wasm/bridge.ts';
import {chooseOpeningLink} from './opening-link.ts';
const prefix='outputs/opening-select-value-20261118',paired='outputs/opening-prefix-paired-20261118',out='outputs/opening-ranking-20261119/nodes';
const json=p=>JSON.parse(read(p)),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const rules=await instantiateCore(read(paired+'/probe.wasm')),bytes=read(prefix+'/cores/new.wasm');
function sample(s,salt){
 if(salt==='archive')return s;
 const codec=new Codec(s),v=codec.encode();v.push(salt,0);new Float64Array(rules.exports.memory.buffer,rules.exports.input_ptr(),v.length).set(v);const n=rules.exports.run(7,v.length,1);assert(n>0);return codec.decode(new Reader(new Float64Array(rules.exports.memory.buffer,rules.exports.output_ptr(),n).slice()));
}
function planOpponent(s){const r=rules.run(s,8,undefined,1).reader;return Array.from({length:r.n()},()=>decodeAction(r));}
const summary=[];
for(const game of [21,22]){
 const root=json(prefix+'/roots/case-'+game+'.json').state,c=json(paired+'/case-'+game+'.json');
 for(const world of c.pairs){
  const salt=world.salt,self=c.actor;let t=0;const agent=await instantiateCore(bytes,()=>t+=.004);
  let s=sample(root,salt),forced=[...c.prefixes[1]],other=[],move=null,firstDifference=null;
  const steps=[],moves=[],reference=world.branches[1].steps.map(x=>x.a),decisions=[];
  while(s.round===1){
   assert(steps.length<500);
   if(s.phase==='turn'&&s.actor===self&&!move){move={turn:s.turn,first:steps.length,main:false};moves.push(move);}
   let a;
   if(forced.length)a=forced.shift();
   else if(s.phase==='round')a={type:'next'};
   else if(s.actor===self){const d=chooseOpeningLink(agent,s);a=d.action;assert(d.diagnostics.spentAfter<=10002);decisions.push({step:steps.length,diag:d.diagnostics,action:a});}
   else{if(!other.length)other=planOpponent(s);a=other.shift();}
   if(firstDifference===null&&!eq(a,reference[steps.length]))firstDifference=steps.length;
   if(move&&['gate','climb','garden','warrior'].includes(a.type))move.main=true;
   const next=rules.advance(s,a);steps.push(a);
   if(move&&next.turn!==move.turn)move=null;s=next;
  }
  assert.equal(moves.length,3);assert.equal(s.phase,'turn');assert.equal(s.turn,0);assert(s.pending.length===0);
  const row={game,salt,rootActor:self,firstDifference,moves,scores:rules.scores(s),steps,decisions};summary.push(row);
  console.log(game,salt,moves.map(m=>m.main),firstDifference);write(out+'/unforced.json',JSON.stringify(summary));
 }
}
