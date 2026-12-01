import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const root=resolve(process.argv[2]??'outputs/mcts-round2-horizon-20261112-5s');
assert.ok(!existsSync(join(root,'protocol.json')),'Preserve existing matches');
const parentDir=resolve('outputs/resource-planning-20261111/reward-safe/stochastic');
const parent=JSON.parse(readFileSync(join(parentDir,'manifest.json'),'utf8'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const original=readFileSync(join(parentDir,'reward-safe.cpp'),'utf8');
assert.equal(sha(original),parent.sourceSha256);
assert.equal(sha(readFileSync(join(parentDir,'after.wasm'))),parent.wasmSha256);
let source=original;
function change(a,b){assert.equal(source.split(a).length,2,a);source=source.replace(a,b);}
const helper=`
// Search horizon only. Rules, scoring, candidates and the legacy value are unchanged.
// EndRound resolves all garden rewards, advances round, and rolls the next dice.
// No third-round action is generated or searched at this leaf.
bool roundHorizonReached(const State &s,int endRound) {
  return endRound>0 && s.round>endRound && s.phase!=Over;
}
struct RoundHorizonTrace {
  int endRound=0,cutoffReturns=0,treeCutoffs=0,terminalReturns=0;
  int minimumRound=0,maximumRound=0,pendingCutoffs=0;
};
static RoundHorizonTrace roundHorizonTrace;
double roundHorizonValue(const State &s,int perspective,bool treeLeaf) {
  roundHorizonTrace.cutoffReturns++;
  roundHorizonTrace.treeCutoffs+=treeLeaf;
  if(!roundHorizonTrace.minimumRound)roundHorizonTrace.minimumRound=s.round;
  roundHorizonTrace.minimumRound=std::min(roundHorizonTrace.minimumRound,s.round);
  roundHorizonTrace.maximumRound=std::max(roundHorizonTrace.maximumRound,s.round);
  roundHorizonTrace.pendingCutoffs+=!s.pending.empty()||s.phase!=Turn||s.turn!=0;
  return positionValue(s,perspective);
}
void writeRoundHorizonTrace() {
  put(1);put(roundHorizonTrace.endRound);put(roundHorizonTrace.cutoffReturns);
  put(roundHorizonTrace.treeCutoffs);put(roundHorizonTrace.terminalReturns);
  put(roundHorizonTrace.minimumRound);put(roundHorizonTrace.maximumRound);
  put(roundHorizonTrace.pendingCutoffs);
}
`;
change('bool rollout(State &s, SearchBudget &budget, int width) {',helper+'\nbool rollout(State &s, SearchBudget &budget, int width,int endRound=0) {');
change('s.phase != Over && segment < 60','s.phase != Over && !roundHorizonReached(s,endRound) && segment < 60');
change('  return s.phase == Over;\n}\n\nvoid writeAction', '  return s.phase == Over || roundHorizonReached(s,endRound);\n}\n\nvoid writeAction');
change('  int perspective=0;\n  uint32_t iteration=0;', '  int perspective=0,endRound=0;\n  uint32_t iteration=0;');
change('    n.firstActions=searchActions(source);', `    if(roundHorizonReached(source,endRound)) {
      // A heuristic leaf is never solved and never an exact minimax proof.
      const int id=int(nodes.size());nodes.push_back(std::move(n));
      observed.emplace(nodes[id].key,id);return id;
    }
    n.firstActions=searchActions(source);`);
change('const double begin=wc_now();uniformTrace={};legacyMctsTrace={};macroTrace={};resetStochastic();',
 'const double begin=wc_now();uniformTrace={};legacyMctsTrace={};macroTrace={};resetStochastic();roundHorizonTrace={};');
change('  if(source.phase==Turn)uniformCache.diceStarted=true;',
 '  uniformTree.endRound=source.round==1?2:0;roundHorizonTrace.endRound=uniformTree.endRound;\n  if(source.phase==Turn)uniformCache.diceStarted=true;');
change('    while(!uniformTree.nodes[current].solved) {',
 '    while(!uniformTree.nodes[current].solved&&!roundHorizonReached(state,uniformTree.endRound)) {');
change('const bool done=rollout(state,budget,16);', 'const bool done=rollout(state,budget,16,uniformTree.endRound);');
change('      outcome=uniformTree.terminal(state);uniformTrace.rollouts++;',
 `      if(roundHorizonReached(state,uniformTree.endRound))
        outcome=roundHorizonValue(state,uniformTree.perspective,count==0);
      else {outcome=uniformTree.terminal(state);roundHorizonTrace.terminalReturns++;}
      uniformTrace.rollouts++;`);
change('op != 16 && op != 17)', 'op != 16 && op != 17 && op != 18)');
change('  } else if(op==17){writeStochasticTrace();',
 '  } else if(op==18){writeRoundHorizonTrace();\n  } else if(op==17){writeStochasticTrace();');

// Rule/score code and the complete valuation/candidate policy remain byte identical.
assert.equal(source.slice(0,source.indexOf('double resourceValueAt(')),original.slice(0,original.indexOf('double resourceValueAt(')));
assert.equal(source.slice(source.indexOf('double resourceValueAt('),source.indexOf(helper)),original.slice(original.indexOf('double resourceValueAt('),original.indexOf('bool rollout(')));
const coreDir=join(root,'cores');mkdirSync(coreDir,{recursive:true});
writeFileSync(join(coreDir,'old.cpp'),original);copyFileSync(join(parentDir,'after.wasm'),join(coreDir,'old.wasm'));
const cpp=join(coreDir,'new.cpp'),wasm=join(coreDir,'new.wasm');writeFileSync(cpp,source);
const result=spawnSync(process.env.EMXX??'em++',[cpp,...parent.flags,'-o',wasm],{
 env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')},stdio:'inherit'});
if(result.error)throw result.error;assert.equal(result.status,0);
const builds=[{name:'old',mode:'stochastic-mcts',...parent},
 {name:'new',mode:'stochastic-mcts',parentDir,parentSourceSha256:parent.sourceSha256,parentWasmSha256:parent.wasmSha256,
  sourceSha256:sha(source),wasmSha256:sha(readFileSync(wasm)),flags:parent.flags,horizonRound:2,
  horizonActivation:'All real round-1 decisions, including draft and round-end reward choices',
  cutoff:'After round-2 garden settlement: round=3, phase=Turn, turn=0, pending empty; no round-3 search action',
  leafValue:'Unmodified legacy positionValue(root perspective); never marks a horizon node solved'}];
const protocol={schema:3,title:'实验 MCTS vs 当前 MCTS · 5 秒 20 局',games:20,budgetMs:5000,seedStart:38300,
 matchups:Array.from({length:20},(_,i)=>({game:i+1,seed:38300+Math.floor(i/2),newSeat:i%2})),builds,
 labels:{new:'实验 MCTS · 开局搜至第二轮末',old:'当前 MCTS · 搜至终局'},shortLabels:{new:'实验版',old:'当前版'},
 description:'10 个新种子，交换座位共 20 局。实验版选牌和第一轮决策搜到第二轮庭园结算结束，用原局面估值回传；后两轮及当前版均搜至终局。双方每整动共享 5 秒，连锁选择复用剩余预算；单进程顺序对战，启用防休眠。',
 method:'Single change from frozen repaired stochastic macro UCT: round-1 real decisions (including draft) use round-2-end horizon plus unchanged positionValue. Later-round searches remain terminal. Horizon leaves are not marked solved or exact; the tree also stops at the horizon. Complete C++ garden settlement occurs before cutoff. Candidate generation, first-action coverage, UCT constant, stochastic proposals, reward filter, budget reserve and cached chains are unchanged. Both cores validate every rule transition, full replay and all seven score components.'};
writeFileSync(join(root,'protocol.json'),JSON.stringify(protocol,null,2));
copyFileSync('scripts/live-ai-match.html',join(root,'index.html'));
writeFileSync(join(root,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},games:protocol.matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
console.log(root);
