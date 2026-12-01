import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]??'outputs/mcts-terminal-review-20261114-5s');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve existing experiment');
const parent=resolve('outputs/mcts-optimized-vs-yesterday-20261113-10s/match');
const manifest=JSON.parse(readFileSync(join(parent,'protocol.json'),'utf8')).builds.find(b=>b.name==='new');
const original=readFileSync(join(parent,'cores/new.cpp'),'utf8'),sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(original),manifest.sourceSha256);
let source=original;
const change=(a,b)=>{assert.equal(source.split(a).length,2,a);source=source.replace(a,b);};
change('struct UniformCache {',readFileSync('scripts/terminal-review.hpp','utf8')+'\nstruct UniformCache {');
change('resetStochastic();roundHorizonTrace={};','resetStochastic();roundHorizonTrace={};terminalReviewTrace={};');
change('const double deadline=begin+uniformTrace.allocated;',
 'const double hardDeadline=begin+uniformTrace.allocated;\n  const bool review=uniformCache.diceStarted&&uniformTree.endRound>0;\n  const double deadline=review?begin+uniformTrace.allocated*.6:hardDeadline;');
change('  uniformTrace.newNodes=int(uniformTree.nodes.size())-initialNodes;',
 '  int selectedEdge=uniformTree.best(root);\n  if(review&&uniformTree.nodes[root].visits&&wc_now()<hardDeadline)\n    selectedEdge=terminalReviewBest(source,root,selectedEdge,hardDeadline,transitions);\n  uniformTrace.newNodes=int(uniformTree.nodes.size())-initialNodes;');
change('const auto &e=uniformTree.nodes[root].edges[uniformTree.best(root)];','const auto &e=uniformTree.nodes[root].edges[selectedEdge];');
change('op != 19 && op != 20)', 'op != 19 && op != 20 && op != 27)');
change('  } else if(op==20){','  } else if(op==27){writeTerminalReviewTrace();\n  } else if(op==20){');
const coreDir=join(root,'cores');mkdirSync(coreDir,{recursive:true});
writeFileSync(join(coreDir,'new.cpp'),source);writeFileSync(join(coreDir,'old.cpp'),original);
copyFileSync(join(parent,'cores/new.wasm'),join(coreDir,'old.wasm'));
const built=spawnSync(process.env.EMXX??'em++',[join(coreDir,'new.cpp'),...manifest.flags,'-o',join(coreDir,'new.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
if(built.error)throw built.error;assert.equal(built.status,0);
const old={...manifest,name:'old'},candidate={...manifest,name:'new',terminalReview:true,
 parentSourceSha256:manifest.sourceSha256,parentWasmSha256:manifest.wasmSha256,
 sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(coreDir,'new.wasm')))};
const protocol={schema:9,title:'终局复核 vs 原二轮MCTS · 5秒十局',games:10,budgetMs:5000,seedStart:38840,
 matchups:Array.from({length:10},(_,i)=>({game:i+1,seed:38840+Math.floor(i/2),newSeat:i%2})),builds:[candidate,old],
 labels:{new:'实验版 · 完整链终局复核',old:'对照版 · 原二轮MCTS'},shortLabels:{new:'终局复核',old:'原版'},sampleGameIds:Array.from({length:10},(_,i)=>i+1),
 description:'5个新种子各交换座位，共10局；双方每次完整骰子行动共享5秒。实验版在原本使用截断估值的骰子行动中，分配60%可用时间给原树搜索、40%给12条以内完整链的共同未来终局复核；选牌、估值、规则、后两轮策略保持原实现。',
 method:'Isolated candidate. For dice searches with a heuristic horizon, use 60% of the allocated shared allowance for unchanged MCTS; compare up to 12 visited prepared macro paths during the remaining 40%, with six distinct first-action reservations. All candidates use common hidden worlds and unchanged legacy rollout to actual terminal seven-part scoring. Commit complete paired batches only. Select highest terminal mean; retain original most-visited path if no complete batch. Shared reserves and cache persist. No resource/profession/last-turn tactics or valuation changes; default production untouched.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
writeFileSync(join(root,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:protocol.matchups.map(g=>({...g,status:'pending',history:[]}))}));
console.log(root);
