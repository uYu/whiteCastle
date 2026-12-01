import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {instantiateCore,Codec,Reader} from '../src/game/wasm/bridge.ts';
const root='outputs/opening-select-value-20261118',dir='outputs/opening-ranking-20261119/nodes';
const json=p=>JSON.parse(read(p));
const reference=await instantiateCore(read(root+'/cores/audit.wasm'));
const probe=await instantiateCore(read('outputs/opening-prefix-paired-20261118/probe.wasm'));
function sample(s,salt){
 if(salt==='archive')return s;
 const codec=new Codec(s),v=codec.encode();v.push(salt,0);new Float64Array(reference.exports.memory.buffer,reference.exports.input_ptr(),v.length).set(v);
 const n=reference.exports.run(7,v.length,1);assert(n>0);return codec.decode(new Reader(new Float64Array(reference.exports.memory.buffer,reference.exports.output_ptr(),n).slice()));
}
const targets=json(dir+'/summary.json');assert.equal(targets.length,12);
let changedRoot=0,cache=0,unsampled=0,unrepresented=0;
for(const d of targets){
 const n=d.parents.at(-1);assert(n.chosenActuallyMatchesPrefix);assert(n.eligible.every(i=>n.match.some(c=>c.i===i&&c.cert)));
 if(!d.targetMatches&&d.mode==='cached-path')cache++;
 if(d.calls[0].sameAsReference===false)changedRoot++;
 if(!n.match.length)unrepresented++;
 if(n.match.length&&n.match.every(c=>c.n===0))unsampled++;
}
const runs=json(dir+'/unforced.json');assert.equal(runs.length,8);
let transitions=0;const summary=[];
for(const r of runs){
 let s=sample(json(root+'/roots/case-'+r.game+'.json').state,r.salt);let count=0,main=false,thirdReach=null;let index=0;
 for(const a of r.steps){
  if(index===r.moves[2].first){const oracle=probe.run(s,9).reader,cap=oracle.n(),expanded=oracle.n(),len=oracle.n();thirdReach={status:len?'yes':cap?'unknown':'no',expanded};}
  index++;
  if(s.actor===r.rootActor&&s.turn<6&&s.players.every(p=>p.start)&&['garden','gate','warrior','climb'].includes(a.type))main=true;
  const n=reference.advance(s,a);
  if(s.round===1&&s.actor===r.rootActor&&s.turn!==n.turn&&s.turn<6){count+=Number(main);main=false;}
  s=n;transitions++;
 }
 assert.equal(s.round,2);assert.equal(s.turn,0);assert.equal(s.pending.length,0);
 assert.deepEqual(reference.scores(s),r.scores);
 assert.equal(count,r.moves.filter(m=>m.main).length);
 summary.push({game:r.game,salt:r.salt,actualMain:count,thirdReach,firstMismatch:r.firstDifference});
}
write(dir+'/checks.json',JSON.stringify({replayed:transitions,targets:12,cache,unrepresented,unsampled,changedRoot,summary},null,2));
