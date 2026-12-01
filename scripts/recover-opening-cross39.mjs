import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {instantiateCore,decodeAction,Reader,Codec} from '../src/game/wasm/bridge.ts';
import {formatAction} from '../src/game/action-labels.ts';
import {chooseOpeningLink} from './opening-link.ts';
const src='outputs/opening-select-value-20261118',out='outputs/opening-ranking-20261119/cross39';
const c=JSON.parse(read(src+'/cases/case-39.json')),root=JSON.parse(read(src+'/roots/case-39.json')).state;
const prev=c.variants.new,chosen=prev.diagnostics.chosen,manifest=JSON.parse(read(src+'/build.json')).builds.find(b=>b.name==='new');
let cpp=read(src+'/cores/new.cpp','utf8');
assert.equal(createHash('sha256').update(cpp).digest('hex'),manifest.sourceSha256);
function sub(a,b){assert.equal(cpp.split(a).length,2);cpp=cpp.replace(a,()=>b);}
sub('Action openingSearch(const State &source,int difficulty,int &nodes) {','struct HistoricalSample { uint32_t salt; double value; vector<Action> path; };\nstatic vector<HistoricalSample> historicalSamples;\nAction openingSearch(const State &source,int difficulty,int &nodes) {');
sub('  while(!budget.exhausted()) {\n    const uint32_t salt=++openingTree.iteration','  while(openingTrace.simulations < '+prev.diagnostics.simulations+') {\n    const uint32_t salt=++openingTree.iteration');
sub('      e.example=std::move(plan);','      if(route[0].edge=='+chosen+')historicalSamples.push_back({salt,v,plan});\n      e.example=std::move(plan);');
sub('(op > 4 && op != 6 && op != 7)','(op > 4 && op != 6 && op != 7 && op != 8)');
sub('  } else if(op==6) {','  } else if(op==8) {\n    put(historicalSamples.size());for(const auto &entry:historicalSamples){put(entry.salt);put(entry.value);put(entry.path.size());for(const auto &a:entry.path)writeAction(a);}\n  } else if(op==6) {');
write(out+'/recovery.cpp',cpp);
execFileSync(process.env.EMXX??'em++',[out+'/recovery.cpp',...manifest.flags,'-o',out+'/recovery.wasm'],{env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')},stdio:'inherit'});
const core=await instantiateCore(read(out+'/recovery.wasm'),()=>0);
const exact=chooseOpeningLink(core,root);
assert.deepEqual(exact.candidates,prev.candidates);
assert.equal(exact.diagnostics.chosen,chosen);
const r=core.run(root,8).reader;
const samples=Array.from({length:r.n()},()=>({salt:r.n(),rolloutEstimate:r.n(),actions:Array.from({length:r.n()},()=>decodeAction(r))}));
assert.equal(samples.length,13);assert.equal(r.index,r.values.length);
const probe=await instantiateCore(read('outputs/opening-prefix-paired-20261118/probe.wasm'));
const audit=await instantiateCore(read(src+'/cores/audit.wasm'));
const sig=(s,p)=>{const x=s.players[p];return x.gardeners.length+x.warriors.length+x.courtiers.length+x.courtiers.reduce((n,c)=>n+c.floor,0)};
function sample(salt){
 const codec=new Codec(root),input=codec.encode();input.push(salt,0);
 new Float64Array(probe.exports.memory.buffer,probe.exports.input_ptr(),input.length).set(input);
 const n=probe.exports.run(7,input.length,1);assert(n>0);return codec.decode(new Reader(new Float64Array(probe.exports.memory.buffer,probe.exports.output_ptr(),n).slice()));
}
function follow(initial,queued,closed){
 let s=initial,turn=null;
 const moves=[],steps=[];let queue=[...queued];
 while(s.round===1){
  if(s.phase==='turn'&&!turn){turn={actor:s.actor,turn:s.turn,whichStep:steps.length,sig:sig(s,s.actor)};moves.push(turn);}
  let a;
  if(queue.length)a=queue.shift();
  else if(s.phase==='round'){a={type:'next'};assert(!closed);}
  else{
   assert(!closed);
   const response=probe.run(s,8,undefined,turn&&s.actor===c.actor&&turn.sig===sig(s,c.actor)?2:1).reader;
   queue=Array.from({length:response.n()},()=>decodeAction(response));a=queue.shift();
  }
  const n=audit.advance(s,a);assert.deepEqual(probe.advance(s,a),n);
  steps.push({action:a,label:formatAction(s,a).label,actor:s.actor,turn:s.turn});
  if(turn&&(n.turn!==turn.turn||n.phase==='round'||n.round>1)){turn.main=sig(n,turn.actor)>turn.sig;turn=null;}
  s=n;
 }
 assert.equal(s.round,2);assert.equal(s.turn,0);assert.equal(s.pending.length,0);assert.equal(queue.length,0);
 return {steps,moves,main:moves.filter(m=>m.actor===c.actor).map(m=>m.main),scores:audit.scores(s)};
}
for(const x of samples){
 const start=sample(x.salt);
 x.tree=follow(start,x.actions,true);assert.deepEqual(x.tree.main,[true,true,true]);
 x.fixed=follow(start,prev.candidates[chosen].path,false);
 const offset=x.tree.steps.findIndex((s,i)=>JSON.stringify(s.action)!==JSON.stringify(x.fixed.steps[i]?.action));
 x.divergence=offset<0?null:{step:offset,tree:x.tree.steps[offset],fixed:x.fixed.steps[offset]};
}
write(out+'/original-thirteen.json',JSON.stringify({method:'Replay exactly 534 complete backups in the cold frozen tree. Reproduced every candidate path, visits, payoff/mean, linkage counts, example salt, example actions, example opening score and profit exactly. Extract the 13 salts/routes visiting edge 10. Fixed-policy execution on each of the same 13 worlds uses same setup prefix, both agents op8. Stop at round 2 start.',rootCandidatesMatched:exact.candidates.length,simulations:prev.diagnostics.simulations,samples},null,2));
const labels=['家族分','钱币与印章','剩余资源','岁时影响力','家臣','武士','园丁'];
const rows=[['salt','continuation','seat',...labels,'round2StartTotal']];
for(const x of samples)for(const mode of ['tree','fixed'])x[mode].scores.forEach((sc,p)=>rows.push([x.salt,mode,p,...sc,sc.reduce((a,b)=>a+b,0)]));
write(out+'/original-thirteen-scores.csv',rows.map(x=>x.join(',')).join('\n')+'\n');
console.log('all',exact.candidates.length,'candidates match; 13/13 exact saved samples; same-salt fixed main count',samples.filter(x=>x.fixed.main.every(Boolean)).length);
