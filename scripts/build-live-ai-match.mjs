import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/ai-reward-match-20261111-2s');
assert.ok(!existsSync(join(root,'protocol.json')),'Use a fresh match directory');
const sha=x=>createHash('sha256').update(x).digest('hex');
const archived='audits/strategy-normal-38000-4c26c6de08ed';
const current=JSON.parse(readFileSync('native/wasm-build.json','utf8'));
const prior=JSON.parse(readFileSync(join(archived,'wasm-build.json'),'utf8'));
const entries=[['old',readFileSync(join(archived,'candidate-source.cpp'),'utf8'),prior],
 ['new',readFileSync('native/white_castle.cpp','utf8'),current]];
mkdirSync(join(root,'cores'),{recursive:true});const builds=[];
for(const [name,original,manifest]of entries){
 assert.equal(sha(original),manifest.sourceSha256);
 const needle='const double totalBudget = difficulty == 2 ? 8000 : 5000;';
 assert.equal(original.split(needle).length,2);
 const source=original.replace(needle,'const double totalBudget = 2000;');
 const cpp=join(root,'cores',name+'.cpp'),wasm=join(root,'cores',name+'.wasm');writeFileSync(cpp,source);
 const result=spawnSync(process.env.EMXX??'em++',[cpp,...manifest.flags,'-o',wasm],{
  env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')},stdio:'inherit'});
 if(result.error)throw result.error;assert.equal(result.status,0);
 builds.push({name,parentSourceSha256:sha(original),parentWasmSha256:manifest.wasmSha256,
  sourceSha256:sha(source),wasmSha256:sha(readFileSync(wasm)),flags:manifest.flags});
}
const protocol={schema:1,games:5,budgetMs:2000,seedStart:38110,
 matchups:Array.from({length:5},(_,i)=>({game:i+1,seed:38110+i,newSeat:i%2})),builds,
 labels:{new:'当前修复版 AI',old:'修复前旧 AI · 4c26'},
 method:'Five independent openings, alternating candidate seats (3 vs 2). Both sides use a real-clock shared 2000ms whole-dice-action allowance. Original reserve, caches, exact stops, widths and rollout policies retained. Single sequential match process; no concurrent search. All actions, state transitions and seven-component scores validated by C++ cores. Not five paired seeds and not a formal 5s strength evaluation.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
const initial={status:'ready',protocol,completed:0,wins:{new:0,old:0},games:protocol.matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()};
writeFileSync(join(root,'status.json'),JSON.stringify(initial));console.log(root);
