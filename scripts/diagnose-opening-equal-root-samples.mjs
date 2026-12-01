// Isolated diagnostic build. Give each saved draft prefix the same hidden worlds
// and simulation count; descendants keep the frozen openingSelect and rollout.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync as read,writeFileSync as write,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {instantiateCore,decodeAction} from '../src/game/wasm/bridge.ts';
const src='outputs/opening-select-value-20261118',out='outputs/opening-ranking-20261119/root-equal';
mkdirSync(out,{recursive:true});
const cfg=JSON.parse(read(src+'/build.json')).builds.find(b=>b.name==='new');
let cpp=read(src+'/cores/new.cpp','utf8');
assert.equal(createHash('sha256').update(cpp).digest('hex'),cfg.sourceSha256);
function edit(old,next){assert.equal(cpp.split(old).length,2);cpp=cpp.replace(old,()=>next);}
edit('int openingSelect(int id) {','static int forcedEdge;\nstatic std::vector<double> observations;\nint openingSelect(int id) {');
edit('while(!budget.exhausted()) {\n    const uint32_t salt=++openingTree.iteration*0x85ebca6bu;',`while(openingTrace.simulations<64 && !budget.exhausted()) {
    const uint32_t salt=(10000u + ++openingTree.iteration)*0x85ebca6bu;`);
edit('const int edge=openingSelect(current);','const int edge=route.empty()?forcedEdge:openingSelect(current);');
edit('openingTrace.simulations++;',`observations.push_back(salt);observations.push_back(linked[source.actor]);observations.push_back(completed[source.actor]);observations.push_back(v);
    for(int z:openingScores)observations.push_back(z);
    openingTrace.simulations++;`);
edit('int nodes=0;const double start=wc_now();const Action a=openingSearch(s,difficulty,nodes);\n    writeAction(a);put(nodes);put(wc_now()-start);writeOpeningTrace();',`get();forcedEdge=get();get();get();get();observations.clear();
    if(s.phase!=Draft||forcedEdge<0||forcedEdge>=24)return -7;
    int nodes=0;openingSearch(s,difficulty,nodes);
    const auto &e=openingTree.nodes[openingTrace.root].edges.at(forcedEdge);
    put(e.path.size());for(const Action &a:e.path)writeAction(a);
    put(openingTrace.simulations);for(double v:observations)put(v);`);
write(out+'/audit.cpp',cpp);
execFileSync('em++',[out+'/audit.cpp',...cfg.flags,'-o',out+'/audit.wasm'],{env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
const bytes=read(out+'/audit.wasm'),rows=[];
for(const game of [21,22]){
 const root=JSON.parse(read(src+'/roots/case-'+game+'.json')).state;
 const cs=JSON.parse(read(src+'/cases/case-'+game+'.json')).variants.new.candidates;
 for(const e of cs){
  const core=await instantiateCore(bytes,()=>0);
  const r=core.run(root,6,{type:'choose',index:e.index}).reader;
  const path=Array.from({length:r.n()},()=>decodeAction(r));assert.deepEqual(path,e.path);
  const n=r.n();assert.equal(n,64);
  const samples=Array.from({length:n},(_,i)=>{
   const salt=r.n(),linked=r.n(),completed=r.n(),margin=r.n();
   assert.equal(salt,Math.imul(10001+i,0x85ebca6b)>>>0);assert.equal(completed,3);
   return {salt,linked,margin,openingScores:Array.from({length:14},()=>r.n())};
  });
  assert.equal(r.index,r.values.length);
  rows.push({game,id:e.index,full:samples.filter(s=>s.linked===3).length,coverage:samples.reduce((n,s)=>n+s.linked,0)/(3*n),samples});
 }
 console.log('complete',game);
}
write(out+'/results.json',JSON.stringify(rows));
