import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {instantiateCore,Codec,Reader,decodeAction,encodeAction} from '../src/game/wasm/bridge.ts';
const out='outputs/opening-ranking-20261119/equal',src='outputs/opening-select-value-20261118';
mkdirSync(out,{recursive:true});
const data=p=>JSON.parse(read(p));
const hash=x=>createHash('sha256').update(x).digest('hex');
const build=data(src+'/build.json').builds.find(x=>x.name==='new');
let cpp=read(src+'/cores/new.cpp','utf8');
assert.equal(hash(cpp), build.sourceSha256);
function replace(needle,replacement){assert.equal(cpp.split(needle).length,2,needle);cpp=cpp.replace(needle,()=>replacement);}
replace('Action openingSearch(const State &source,int difficulty,int &nodes) {','static int forcedRootIndex;\nAction openingSearch(const State &source,int difficulty,int &nodes) {');
replace('SearchBudget budget{nodes,1000000000,begin+openingTrace.allowance};','SearchBudget budget{nodes,1000000000,1e100};');
replace('while(!budget.exhausted()) {\n    const uint32_t salt=++openingTree.iteration*0x85ebca6bu;',`while(!budget.exhausted() && openingTrace.simulations<32) {
    const uint32_t salt=2001u+openingTrace.simulations;`);
replace('const int edge=openingSelect(current);','const int edge=route.empty()?forcedRootIndex:openingSelect(current);');
replace('    openingTrace.simulations++;',`    put(salt);put(v);put(linked[source.actor]);put(completed[source.actor]);
    for(int player=0;player<2;player++)for(int point:score(s,player))put(point);
    for(int n:openingScores)put(n);
    const auto &actions=openingTree.nodes[root].edges[forcedRootIndex].example;put(actions.size());for(auto a:actions)writeAction(a);
    openingTrace.simulations++;`);
replace('int nodes=0;const double start=wc_now();const Action a=openingSearch(s,difficulty,nodes);',`forcedRootIndex=get();
    int nodes=0;const double start=wc_now();const Action a=openingSearch(s,difficulty,nodes);`);
replace('writeAction(a);put(nodes);put(wc_now()-start);writeOpeningTrace();','(void)a;(void)start;put(nodes);put(openingTrace.simulations);put(openingTrace.incomplete);');
const cppPath=out+'/equal.cpp';write(cppPath,cpp);
execFileSync('em++',[cppPath,...build.flags,'-o',out+'/equal.wasm'],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
const audit=await instantiateCore(read(src+'/cores/audit.wasm'));
const trace=data('outputs/opening-ranking-20261119/nodes/trace-22-archive.json'),node=trace.trace.find(t=>t.step===30);
const repairPath=[{type:'place',color:'coral',side:'right',space:'room3'},{type:'garden',index:2},{type:'castle',room:1,row:2}];
const repair=node.candidates.find(c=>JSON.stringify(c.path)===JSON.stringify(repairPath));
const prior=node.candidates.find(c=>c.index===node.diag.chosen);
assert(repair.certified&&prior.certified);assert.notEqual(repair.index,prior.index);
let state=data(src+'/roots/case-22.json').state;
for(const a of trace.reference.slice(0,30))state=audit.advance(state,a);
assert.equal(state.phase,'turn');assert.equal(state.actor,1);assert.equal(state.turn,3);
const groups=[{name:'repair',edge:repair},{name:'selection',edge:prior}];
const report={parentSourceSha256:build.sourceSha256,diagnosticSha256:hash(cpp),stateSha256:hash(JSON.stringify(state)),method:'32 completed frozen op6 simulations per forced certified root path, same fresh salts 2001..2032; separate initially cold persistent subtree per arm. Original generation widths, opponent selection and leaf rollouts; no external games. Coverage on residual two own actions. Op7 replays every saved first-round plan.',arms:[]};
for(const {name,edge} of groups){
  const core=await instantiateCore(read(out+'/equal.wasm'));
  const codec=new Codec(state),input=codec.encode();input.push(edge.index);
  new Float64Array(core.exports.memory.buffer,core.exports.input_ptr(),input.length).set(input);
  const n=core.exports.run(6,input.length,1);assert(n>0);
  const r=new Reader(new Float64Array(core.exports.memory.buffer,core.exports.output_ptr(),n).slice());
  const samples=[];
  for(let i=0;i<32;i++){
    const salt=r.n(),value=r.n(),linked=r.n(),completed=r.n(),terminalSeatScores=Array.from({length:2},()=>Array.from({length:7},()=>r.n())),openingScores=Array.from({length:14},()=>r.n()),path=Array.from({length:r.n()},()=>decodeAction(r));
    assert.equal(salt,2001+i);assert.equal(completed,2);assert.deepEqual(path.slice(0,edge.path.length),edge.path);
    const replay=codec.encode();replay.push(salt,path.length,...path.flatMap(encodeAction));
    new Float64Array(audit.exports.memory.buffer,audit.exports.input_ptr(),replay.length).set(replay);
    const endSize=audit.exports.run(7,replay.length,1);assert(endSize>0);
    const end=codec.decode(new Reader(new Float64Array(audit.exports.memory.buffer,audit.exports.output_ptr(),endSize).slice()));
    assert.equal(end.round,2);assert.equal(end.turn,0);assert.equal(end.pending.length,0);
    const seatScores=audit.scores(end);assert.deepEqual([...seatScores[1],...seatScores[0]],openingScores);
    samples.push({salt,value,linked,completed,terminalSeatScores,round2SeatScores:seatScores,path});
  }
  const nodes=r.n(),total=r.n(),incomplete=r.n();assert.equal(total,32);assert.equal(incomplete,0);assert.equal(r.index,r.values.length);
  const full=samples.filter(s=>s.linked===s.completed),avg=(xs)=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
  report.arms.push({name,index:edge.index,path:edge.path,nodes,full:full.length,coverage:avg(samples.map(s=>s.linked/s.completed)),mean:avg(samples.map(s=>s.value)),conditional:avg(full.map(s=>s.value)),samples});
}
write(out+'/results.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report.arms.map(({samples,...x})=>x)));
