import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {patchStockValue,oldStockReturn,newStockReturn} from './stock-value-patch.mjs';
const root=resolve(process.argv[2]??'outputs/stock-value-20261115');
assert.ok(!existsSync(join(root,'native/protocol.json')),'Preserve frozen experiment');
const native=JSON.parse(readFileSync('native/wasm-build.json','utf8'));
const mctsDir=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
const mcts=JSON.parse(readFileSync(join(mctsDir,'protocol.json'),'utf8')).builds.find(b=>b.name==='new');
const sha=x=>createHash('sha256').update(x).digest('hex');
const sources=[{kind:'native',cpp:'native/white_castle.cpp',wasm:'src/game/wasm/white-castle.wasm',manifest:native},
 {kind:'mcts',cpp:join(mctsDir,'cores/new.cpp'),wasm:join(mctsDir,'cores/new.wasm'),manifest:mcts}];
const builds=[];
for(const item of sources){
 const original=readFileSync(item.cpp,'utf8');assert.equal(sha(original),item.manifest.sourceSha256);assert.equal(sha(readFileSync(item.wasm)),item.manifest.wasmSha256);
 const dir=join(root,item.kind,'cores');mkdirSync(dir,{recursive:true});
 const source=patchStockValue(original,{diagnostics:true});
 writeFileSync(join(dir,'old.cpp'),original);copyFileSync(item.wasm,join(dir,'old.wasm'));writeFileSync(join(dir,'new.cpp'),source);
 const flags=item.manifest.flags;
 const run=spawnSync(process.env.EMXX??'em++',[join(dir,'new.cpp'),...flags,'-o',join(dir,'new.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
 if(run.error)throw run.error;assert.equal(run.status,0);
 const control={name:'old',mode:item.kind==='mcts'?'stochastic-mcts':'default',sourceSha256:sha(original),wasmSha256:item.manifest.wasmSha256,flags,...(item.kind==='mcts'?{horizonRound:2,draftEndRound:2}:{})};
 const candidate={...control,name:'new',sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(dir,'new.wasm'))),parentSourceSha256:control.sourceSha256,parentWasmSha256:control.wasmSha256};
 const build={kind:item.kind,control,candidate,productionSourceSha256:sha(patchStockValue(original)),productionChanged:false};
 writeFileSync(join(root,item.kind,'build.json'),JSON.stringify(build,null,2));builds.push(build);
 if(item.kind==='native'){
  const protocol={schema:10,title:'资源用途估值校准 vs 当前正式AI · 5秒十局',games:10,budgetMs:5000,seedStart:38900,
   matchups:Array.from({length:10},(_,i)=>({game:i+1,seed:38900+Math.floor(i/2),newSeat:i%2})),builds:[candidate,control],
   labels:{new:'实验版 · 资源保留或用途价值',old:'当前正式版 · 资源价值相加'},shortLabels:{new:'估值校准','old':'当前正式版'},sampleGameIds:Array.from({length:10},(_,i)=>i+1),
   description:'当前页面C++束搜索核心作对照；5个新种子交换座位，共10局。双方标准难度，每整动共享5秒。只将资源与钱印的保留分和折扣后用途值相加改为取较高者；人物、灯笼、庭园项及全部搜索算法和预算规则保持原样。',
   method:'Single global evaluator change in current production beam-chain core: total + max(0, discounted stock-use value - exact retained stock score) + unchanged discounted non-stock potential. Same weights, root/action-chain coverage, hidden sampling, rollout, paired elimination, reserves and cache. Applies to draft, candidate ranking and both players in future rollout. Five fresh seeds with swapped seats, both normal 5s per whole dice action. Rules, legality, transitions and seven-part scoring unchanged. MCTS build is a compatibility/fixed-position check, not the primary strength sample.'};
  writeFileSync(join(root,item.kind,'protocol.json'),JSON.stringify(protocol,null,2));copyFileSync('scripts/live-ai-match.html',join(root,item.kind,'index.html'));
  writeFileSync(join(root,item.kind,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:protocol.matchups.map(g=>({...g,status:'pending',history:[]}))}));
 }
}
writeFileSync(join(root,'formula.json'),JSON.stringify({old:oldStockReturn,new:newStockReturn,builds,limitation:'Alternative-use envelope is a calibration hypothesis, not an exact solution for mixed retention/spending or remaining-action feasibility.'},null,2));
console.log(root);
