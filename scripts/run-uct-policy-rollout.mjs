import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync,readdirSync,openSync,closeSync} from 'node:fs';
import {resolve,dirname,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
const root=resolve(process.argv[2]??'outputs/uct-policy-rollout-20261107');
const sha=x=>createHash('sha256').update(x).digest('hex');
assert.ok(!existsSync(resolve(root,'executor-manifest.json')),'Preserve frozen evaluation');
const build=JSON.parse(readFileSync(resolve(root,'core/manifest.json'),'utf8'));
const gate=JSON.parse(readFileSync(resolve(root,'mechanism-probe.json'),'utf8'));
assert.equal(gate.rows.length,3);assert.ok(gate.rows.every(r=>r.covered===r.roots&&r.rollouts>0&&!r.fallback));
const copy=(from,to)=>{mkdirSync(dirname(to),{recursive:true});copyFileSync(from,to);};
const runtime=['scripts/evaluate-uct-policy-rollout.mjs','scripts/uct-policy-rollout.ts','scripts/policy-selfplay.ts','scripts/value-batch-plan.mjs',
 'src/game/wasm/bridge.ts','src/game/types.ts','src/game/data.ts','src/game/engine.ts','src/game/yards.ts'];
for(const file of runtime)copy(resolve(file),resolve(root,'executor',file));
writeFileSync(resolve(root,'executor/package.json'),'{"type":"module"}\n');
const legacy=resolve('audits/strategy-normal-37000-1041dad8f879');
for(const [from,to]of [['after.wasm','strongest-legacy.wasm'],['candidate-source.cpp','strongest-legacy.cpp'],['wasm-build.json','strongest-legacy-build.json']])
 copy(resolve(legacy,from),resolve(root,'frozen',to));
for(const [from,to]of [['after.wasm','uniform-parent.wasm'],['uct-uniform.cpp','uniform-parent.cpp'],['manifest.json','uniform-parent-build.json']])
 copy(resolve('outputs/uct-uniform-20261107/core',from),resolve(root,'frozen',to));
assert.equal(sha(readFileSync(resolve(root,'frozen/strongest-legacy.wasm'))),'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
const protocol={experiment:'uct-policy-rollout-20261107-v2',candidateSha256:build.wasmSha256,
 baselineSha256:'1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6',modelSha256:build.modelSha256,
 seeds:[7000000,7000001,7000002,7000003,7000004],gamesPerArm:10,games:20,uniqueOpenings:5,swappedSeats:true,
 arms:{0:'uniform-control',1:'policy-rollout'},workersPerArm:2,completeDiceActionBudgetMs:5000,explorationScoreUnits:20,
 policy:'Mode0 original uniform atomic rollout; mode1 four IID uniform legal public-prefix proposals, frozen model softmax temperature 1, both simulated players',
 proposalCount:4,temperature:1,proposalDistribution:'Uniform legal micro-actions; stop at macro end or first reveal; no heuristic candidate pruning; duplicates retained',
 reward:'True C++ terminal score difference, ties zero; incomplete simulations discarded',
 budget:'Same shared 5-second complete dice action including proposal generation and inference; unchanged reserve/UCT/solver/extraction',
 control:'Original fast uniform rollout bypasses all proposal generation and inference; fixed-clock equality against archived UCT verified',
 limitations:'Existing model was trained with heuristic-generated whole prefixes; this experiment changes proposal distribution and pays full inference cost. It does not claim an atomic-action policy or isolate quality from throughput.',
 modelTraining:'None; generation 12694 frozen; no value head, no learned tree prior',
 productionSourceSha256:build.parentSourceSha256,productionWasmSha256:build.productionWasmSha256,
 acceptance:'Compare paired opening/seat margins against same strongest legacy; exploratory 5 independent opening pairs; production unchanged'};
writeFileSync(resolve(root,'experiment-protocol.json'),JSON.stringify(protocol,null,2)+'\n');
const files={};
function walk(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){
 const path=resolve(dir,entry.name);if(entry.isDirectory())walk(path);else files[relative(root,path)]=sha(readFileSync(path));
}}
for(const dir of ['core','executor','frozen'])walk(resolve(root,dir));
for(const file of ['experiment-protocol.json','mechanism-probe.json'])files[file]=sha(readFileSync(resolve(root,file)));
writeFileSync(resolve(root,'executor-manifest.json'),JSON.stringify({files},null,2)+'\n');
const jobs=[];
for(const armIndex of [0,1])for(let worker=0;worker<2;worker++)jobs.push(new Promise((done,reject)=>{
 const log=openSync(resolve(root,`arm-${armIndex}-worker-${worker}.log`),'a');
 const child=spawn(process.execPath,['--experimental-strip-types',resolve(root,'executor/scripts/evaluate-uct-policy-rollout.mjs'),root,String(armIndex),String(worker),'2'],
  {stdio:['ignore',log,log]});closeSync(log);
 console.log(JSON.stringify({started:true,armIndex,worker,pid:child.pid}));
 child.on('error',reject);child.on('exit',(code,signal)=>{console.log(JSON.stringify({finished:true,armIndex,worker,code,signal}));done({armIndex,worker,code,signal});});
}));
const completed=await Promise.all(jobs);
writeFileSync(resolve(root,'execution-complete.json'),JSON.stringify({completed,endedAt:new Date().toISOString()},null,2)+'\n');
assert.ok(completed.every(row=>row.code===0),'A worker failed; inspect logs');
