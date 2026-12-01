import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {instantiateCore,Codec,Reader,decodeAction} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
const dir='outputs/opening-ranking-20261119/equal',result=JSON.parse(read(dir+'/results.json'));
const core=await instantiateCore(read('outputs/opening-prefix-paired-20261118/probe.wasm'));
const trace=JSON.parse(read('outputs/opening-ranking-20261119/nodes/trace-22-archive.json'));
let source=JSON.parse(read('outputs/opening-select-value-20261118/roots/case-22.json')).state;
for(const a of trace.reference.slice(0,30))source=core.advance(source,a);
function sample(salt){const codec=new Codec(source),input=codec.encode();input.push(salt,0);new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);const n=core.exports.run(7,input.length,1);assert(n>0);return codec.decode(new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice()));}
const byArm=[];
for(const arm of result.arms){
 const worlds=[];
 for(const plan of arm.samples){
  let s=sample(plan.salt),opponent=null,possible=null;
  for(const a of plan.path){
   if(s.turn===4&&s.actor===0&&a.type==='place')opponent=formatAction(s,a).label;
   if(s.turn===5&&s.actor===1&&s.phase==='turn'&&possible===null){const r=core.run(s,9).reader;const truncated=r.n();r.n();possible=r.n()?'yes':truncated?'unknown':'no';}
   s=core.advance(s,a);
  }
  assert(opponent&&possible);worlds.push({salt:plan.salt,opponent,possible,linkedBoth:plan.linked===2});
 }
 const group=Object.groupBy(worlds,x=>x.opponent+' / '+x.possible);
 byArm.push({arm:arm.name,groups:Object.fromEntries(Object.entries(group).map(([k,v])=>[k,v.length])),worlds});
}
write(dir+'/third.json',JSON.stringify(byArm,null,2));console.log(JSON.stringify(byArm.map(({worlds,...s})=>s)));

const cross=[];
const sig=(s,p)=>{const x=s.players[p];return x.courtiers.length+x.gardeners.length+x.warriors.length+x.courtiers.reduce((t,c)=>t+c.floor,0);};
for(const arm of result.arms){
 const trials=[];
 for(const {salt} of arm.samples){
  let s=sample(salt),queue=[...arm.path],turn=-1,start=0,opponent=null,own3=null;
  const actions=[];
  while(s.round===1){
   if(s.turn!==turn){turn=s.turn;start=sig(s,s.actor);}
   if(!queue.length){
    if(s.phase==='round')queue=[{type:'next'}];
    else{const want=s.turn<6&&s.actor===1&&sig(s,s.actor)===start;
      const r=core.run(s,8,undefined,want?2:1).reader;queue=Array.from({length:r.n()},()=>decodeAction(r));}
   }
   const a=queue.shift();assert(a);
   if(s.turn===4&&a.type==='place')opponent=formatAction(s,a).label;
   const next=core.advance(s,a);actions.push(a);
   if(turn===5&&next.turn!==turn)own3=sig(next,1)>start;
   s=next;
  }
  assert.equal(s.turn,0);assert.equal(typeof own3,'boolean');assert(opponent);
  assert.deepEqual(actions.slice(0,arm.path.length),arm.path);
  trials.push({salt,third:own3,opponent,actions,round2Scores:core.scores(s)});
 }
 const groups=Object.groupBy(trials,t=>t.opponent+' / '+t.third);
 cross.push({arm:arm.name,groups:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,v.length])),trials});
}
write(dir+'/fixed-policy-cross.json',JSON.stringify(cross,null,2));console.log(JSON.stringify(cross.map(({trials,...s})=>s)));
