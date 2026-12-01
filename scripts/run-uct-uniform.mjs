import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync,readdirSync,openSync,closeSync} from 'node:fs';
import {resolve,dirname,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
const root=resolve(process.argv[2]??'outputs/uct-uniform-20261107');
const sha=x=>createHash('sha256').update(x).digest('hex');
assert.ok(!existsSync(resolve(root,'executor-manifest.json')),'Preserve frozen evaluation; choose another directory');
const build=JSON.parse(readFileSync(resolve(root,'core/manifest.json'),'utf8'));
const copy=(from,to)=>{mkdirSync(dirname(to),{recursive:true});copyFileSync(from,to);};
const runtime=['scripts/evaluate-uct-uniform.mjs','scripts/uct-uniform.ts','scripts/policy-selfplay.ts','scripts/value-batch-plan.mjs',
  'src/game/wasm/bridge.ts','src/game/types.ts','src/game/data.ts','src/game/engine.ts','src/game/yards.ts'];
for(const file of runtime)copy(resolve(file),resolve(root,'executor',file));
writeFileSync(resolve(root,'executor/package.json'),'{"type":"module"}\n');
const legacy=resolve('audits/strategy-normal-37000-1041dad8f879');
for(const [from,to] of [['after.wasm','strongest-legacy.wasm'],['candidate-source.cpp','strongest-legacy.cpp'],['wasm-build.json','strongest-legacy-build.json']])
 copy(resolve(legacy,from),resolve(root,'frozen',to));
assert.equal(sha(readFileSync(resolve(root,'frozen/strongest-legacy.wasm'))),'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
const protocol={experiment:'uct-uniform-20261107-v1',candidateSha256:build.wasmSha256,
 baselineSha256:'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6',
 seeds:[6800000,6800001,6800002,6800003,6800004],games:10,uniqueOpenings:5,swappedSeats:true,
 completeDiceActionBudgetMs:5000,workers:4,explorationScoreUnits:20,
 policy:'Uniform random legal actions for both actors during rollouts; no neural network',
 reward:'Actual C++ terminal score difference, ties zero; no intermediate heuristic score',
 search:'UCT at every decision depth; complete legal roots; observation children for chance outcomes',
 incomplete:'Discard unfinished simulations, never back up a partial heuristic evaluation',
 budget:'One shared 5-second dice-action allowance including linked choices; 600 ms initial reserve; no iteration/node quota',
 fallback:'Uniform legal action only if no completed root simulation or no time remains',
 setup:'Candidate UCT also controls setup and round-end decisions; legacy uses its archived normal controller',
 productionSourceSha256:build.parentSourceSha256,productionWasmSha256:build.productionWasmSha256,
 acceptance:'Structural correctness first; strength outcome exploratory with only 5 independent opening pairs; do not promote by this batch alone'};
writeFileSync(resolve(root,'experiment-protocol.json'),JSON.stringify(protocol,null,2)+'\n');
const files={};
function walk(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){
 const path=resolve(dir,entry.name);if(entry.isDirectory())walk(path);else files[relative(root,path)]=sha(readFileSync(path));
}}
for(const dir of ['core','executor','frozen'])walk(resolve(root,dir));
files['experiment-protocol.json']=sha(readFileSync(resolve(root,'experiment-protocol.json')));
writeFileSync(resolve(root,'executor-manifest.json'),JSON.stringify({files},null,2)+'\n');
const jobs=Array.from({length:protocol.workers},(_,worker)=>new Promise((resolveJob,reject)=>{
 const log=openSync(resolve(root,`worker-${worker}.log`),'a');
 const child=spawn(process.execPath,['--experimental-strip-types',resolve(root,'executor/scripts/evaluate-uct-uniform.mjs'),root,String(worker),String(protocol.workers)],
   {stdio:['ignore',log,log]});closeSync(log);
 console.log(JSON.stringify({started:true,worker,pid:child.pid}));
 child.on('error',reject);child.on('exit',(code,signal)=>{
   console.log(JSON.stringify({finished:true,worker,code,signal}));resolveJob({worker,code,signal});
 });
}));
const completed=await Promise.all(jobs);
writeFileSync(resolve(root,'execution-complete.json'),JSON.stringify({completed,endedAt:new Date().toISOString()},null,2)+'\n');
assert.ok(completed.every(row=>row.code===0),'A worker failed; inspect its log');
