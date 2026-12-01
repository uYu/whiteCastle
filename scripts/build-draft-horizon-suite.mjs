import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const root=resolve(process.argv[2]??'outputs/mcts-draft-horizons-20261112-10s');
assert.ok(!existsSync(join(root,'suite.json')),'Preserve existing experiments');
const parentDir=resolve('outputs/mcts-round2-horizon-20261112-5s');
const parent=JSON.parse(readFileSync(join(parentDir,'protocol.json'),'utf8')).builds.find(b=>b.name==='new');
const sha=x=>createHash('sha256').update(x).digest('hex');
const source=readFileSync(join(parentDir,'cores/new.cpp'),'utf8');
assert.equal(sha(source),'b7316915172e26f709d24c95f73d4d4a8fc922ba32c6daeb5605c95e9f4737f0');
assert.equal(sha(source),parent.sourceSha256);
const needle='  uniformTree.endRound=source.round==1?2:0;roundHorizonTrace.endRound=uniformTree.endRound;';
assert.equal(source.split(needle).length,2);
const marker='Action uniformSearch(const State &source,int totalBudget,int &transitions) {';
assert.equal(source.split(marker).length,2);
mkdirSync(join(root,'cores'),{recursive:true});
const builds=new Map();
for(const endRound of [0,1,2]){
 const helper=`constexpr int draftSearchEndRound=${endRound};
int realSearchEndRound(const State &s,bool diceStarted) {
  const bool draft=s.round==1&&s.turn==0&&
    (s.phase==Draft||(s.phase==Resolve&&!diceStarted));
  return draft?draftSearchEndRound:(s.round==1?2:0);
}
`;
 const changed=source.replace(marker,helper+marker).replace(needle,
  '  uniformTree.endRound=realSearchEndRound(source,uniformCache.diceStarted);roundHorizonTrace.endRound=uniformTree.endRound;');
 // Rules, scoring, candidate generation, valuation, and the entire search body
 // remain identical. The three builds differ only in this draft constant.
 assert.equal(changed.replace(helper,'').replace('  uniformTree.endRound=realSearchEndRound(source,uniformCache.diceStarted);roundHorizonTrace.endRound=uniformTree.endRound;',needle),source);
 const name=endRound?'draft-r'+endRound:'draft-terminal',cpp=join(root,'cores',name+'.cpp'),wasm=join(root,'cores',name+'.wasm');
 writeFileSync(cpp,changed);
 const result=spawnSync(process.env.EMXX??'em++',[cpp,...parent.flags,'-o',wasm],{
  env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')},stdio:'inherit'});
 if(result.error)throw result.error;assert.equal(result.status,0);
 builds.set(endRound,{mode:'stochastic-mcts',sourceSha256:sha(changed),wasmSha256:sha(readFileSync(wasm)),flags:parent.flags,
  parentSourceSha256:parent.sourceSha256,horizonRound:2,draftEndRound:endRound,
  dicePolicy:'Identical for all controllers: real round-1 dice/reward decisions end after round-2 garden settlement; rounds 2 and 3 search to terminal.',
  leafValue:'Unchanged legacy positionValue; heuristic horizon leaves are never marked solved.'});
}
const groups=[1,2].map(round=>({id:'round-'+round,path:'round-'+round,round,title:'选牌搜到第'+round+'轮末 vs 老选牌',games:50}));
for(const group of groups){
 const dir=join(root,group.path);mkdirSync(join(dir,'cores'),{recursive:true});
 for(const [who,endRound]of [['new',group.round],['old',0]]){
  const name=endRound?'draft-r'+endRound:'draft-terminal';
  for(const ext of ['cpp','wasm'])copyFileSync(join(root,'cores',name+'.'+ext),join(dir,'cores',who+'.'+ext));
 }
 const protocol={schema:6,title:group.title+' · 10 秒 · 50 局',games:50,budgetMs:10000,seedStart:38500,
  suiteGroup:group.id,draftEndRound:group.round,
  matchups:Array.from({length:50},(_,i)=>({game:i+1,seed:38500+Math.floor(i/2),newSeat:i%2})),
  builds:[{name:'new',...builds.get(group.round)},{name:'old',...builds.get(0)}],
  labels:{new:'新选牌 · 第'+group.round+'轮末',old:'老选牌 · 终局'},shortLabels:{new:'新选牌',old:'老选牌'},
  budgetDescription:'双方全程 10 秒 · 每个完整骰子行动共享预算 · 25 个种子换座，共 50 局',
  description:'唯一变量为真实选牌及其初始资源连锁的搜索终点：新方搜到第'+group.round+'轮庭园结算结束，老方搜至终局。之后双方骰子策略完全相同：第一轮搜到第二轮末，后两轮搜至终局。选牌和初始资源选择共享 10 秒；每个完整骰子行动及其连锁选择共享 10 秒；独立轮末奖励链也为 10 秒。实际进行双方选牌，不导入固定开局。两组使用同样 25 个新种子，各交换座位，共 50 局，顺序运行并防休眠。',
  method:'Only draftSearchEndRound differs between the C++/Wasm programs. The real-root draft stage is fixed for the entire simulated search, including initial resource choices, and resets on the first real Turn. All subsequent search parameters and rules are identical. Cutoffs follow complete garden settlement and are estimates, never solved proofs. Both C++ cores validate all transitions, terminal score components and full replays.',
  downloadPrefix:'mcts-draft-r'+group.round+'-10s'};
 writeFileSync(join(dir,'protocol.json'),JSON.stringify(protocol,null,2));
 copyFileSync('scripts/live-ai-match.html',join(dir,'index.html'));
 writeFileSync(join(dir,'status.json'),JSON.stringify({status:'ready',protocol,completed:0,wins:{new:0,old:0},
  games:protocol.matchups.map(g=>({...g,status:'pending',history:[]})),updatedAt:new Date().toISOString()}));
}
const suite={schema:1,title:'MCTS 选牌 · 搜索深度对照',groups,totalGames:100,budgetMs:10000,
 description:'第一轮末 / 第二轮末，各对照老选牌。每组 50 局，同样 25 个种子换座；全程每整动 10 秒。选牌后策略相同，顺序运行，避免争抢算力。',
 createdAt:new Date().toISOString()};
writeFileSync(join(root,'suite.json'),JSON.stringify(suite,null,2));
writeFileSync(join(root,'suite-status.json'),JSON.stringify({status:'ready',updatedAt:new Date().toISOString(),groups:groups.map(g=>({id:g.id,status:'pending'}))}));
writeFileSync(join(root,'chart-history.json'),JSON.stringify({groups:{}}));
copyFileSync('scripts/live-draft-suite.html',join(root,'index.html'));
console.log(root);
