import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
assert.equal(process.argv.length,3,'Usage: node scripts/build-linked-adaptive.mjs OUTPUT');
const dir=resolve(process.argv[2]);
const base='outputs/advance-chain-vs-5647a6f-5s-100-v1';
const original='outputs/linked-search-5647a6f-100-v1';
const read=(file,d=base)=>readFileSync(join(d,file));
const sha=x=>createHash('sha256').update(x).digest('hex');
const parent=JSON.parse(read('long-build.json'));
const {flags}=JSON.parse(read('coverage-build.json'));
assert.equal(JSON.parse(read('summary.json',original)).summaries.find(x=>x.role==='after').wins,72);
assert.equal(sha(read('before.wasm')),'898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
for(const file of ['before.cpp','before.wasm'])assert(read(file).equals(read(file,original)));
assert.deepEqual(parent.budgets,{before:5000,after:5000});
assert(parent.chain && parent.pooledStock && !parent.zeroEarlyStock);
assert(parent.advanceCheck && !parent.adaptiveReview);
assert.equal(sha(read('after.wasm')),'be502bffa6bd6ad5efa947cd2f309da338897b7823d15e74d1a099411e8798c2');
let code=read('after.cpp').toString();
assert.equal(sha(code),'cfbd7d36d5cd512147b2ac79ced9340248650839d485554546732308cbff608e');
function edit(a,b){assert.equal(code.split(a).length,2,a);code=code.replace(a,()=>b);}
function section(first,end,replacement){
  const i=code.indexOf(first), j=code.indexOf(end,i);
  assert(i>=0 && j>i,first);
  edit(code.slice(i,j),replacement);
}
section('  size_t stock=trials.size();\n  for(const auto &c:choices)', '  counters[StockProbe]=1;',`  // Only spend time forecasting a competitive resource plan. Compare on
  // common screening worlds. A new (unscored) plan can still win training.
  const auto lead=choices.front().id;
  size_t stock=trials.size();
  double bestStock=-1e99;
  for(const auto &c:choices) {
    if(!stockOnly(s,trials[c.id])) continue;
    if(c.id==lead){stock=lead;break;}
    const auto e=pairedScreen(trials[c.id],trials[lead]);
    if(e.n>=2 && e.mean()+std::min(1.5,.5*e.error())>=-1. && e.mean()>bestStock){
      stock=c.id;
      bestStock=e.mean();
    }
  }
  if(stock==trials.size()) return none;
`);
section('  // One reserved deployment','  struct Bound { size_t index;',`  // Keep the incumbent and strongest challenger. Admit more only if
  // measured cost leaves room for five full batches plus a safety margin.
  const double now=wc_now();
  const double unit=std::max(.001,(now-start)/(choices.size()*counters[Train]));
  const double cost=unit*(depth==3 && !counters[Deep] ? 1.35 : 1.);
  size_t cap=2;
  while(cap<4 && (cap+1)*cost*6.<=budget.deadline-now) ++cap;
`);
edit('    if (active.size()>=4 || (active.size()+1)*unit*5>budget.deadline-now) break;',
     '    if (active.size()>=cap) break;');
section('    const bool challenge=!duel', '    const uint32_t salt=0xb1497d55u',`    // Decide whether to stress the NEXT fresh world before observing it.
    // Require three finished ordinary batches and budget enough paired
    // samples to make the existing risk estimate usable.
    const double begin=wc_now();
    bool close=false;
    if(counters[Validate]>=3) {
      double best=0.,second=-1e99,err=0.,other=0.;
      for(auto i:active) if(i) {
        const auto &e=pairs[i][0].usual;
        if(e.mean()>best){
          second=best;other=err;best=e.mean();err=e.error();
        } else if(e.mean()>second){second=e.mean();other=e.error();}
      }
      close=best-second<=1.+1.5*(err+other);
    }
    const int need=std::max(1,3-counters[ReplyPairs]);
    const bool challenge=close && budget.deadline-begin>2.25*need*batchCost;
`);
edit('  Evidence replyChange[5]{};', '  Evidence replyChange[5]{};\n  double batchCost=cost*active.size();');
edit('depth,true,challenge,batch[i]', 'depth,true,false,batch[i]');
section('    // Each paired test holds', '    if (active.size()>2 && counters[Validate]>=5)',`    // Commit the whole ordinary batch first, even when a secondary
    // opponent reply is interrupted by the shared deadline.
    batchCost=.6*batchCost+.4*(wc_now()-begin);
    ++counters[Validate];
    ++diagnostics.linkedWorlds;
    counters[Finalists]=std::max(counters[Finalists],int(active.size()));
    for(auto i:active) {
      trace[choices[i].id].stage=3;
      if(i==guard) counters[Protected]=1;
      recordBranches(batch[i]);
      for(auto j:active) if(i!=j)
        pairs[i][j].add(batch[i].margin-batch[j].margin,false);
    }
    if(challenge) {
      for(auto i:active) {
        auto &c=choices[i];
        if(!examine(sampleHidden(s,salt),s,trials[c.id],c,budget,width,
                    depth,true,true,alternateBatch[i],true)){complete=false;break;}
      }
      if(!complete)break;
      ++counters[ReplyPairs];
      bool alternate=false;
      for(auto i:active){
        recordBranches(alternateBatch[i]);
        alternate |= alternateBatch[i].differentReply;
        counters[DifferentLanding]+=alternateBatch[i].differentSpot;
        replyChange[i].add(alternateBatch[i].margin-batch[i].margin);
      }
      counters[Alternate]+=alternate;
    }
`);
edit('if (i==leader || (duel && (i==guard || stockOnly(s,trials[choices[i].id])))) return false;',
     'if (i==leader) return false;');
edit('now + (now-begin)*1.6 >= budget.deadline',
     'now + (now-begin)*(1.+7.5/candidates.size()) >= budget.deadline');
const env={...process.env,EM_CACHE:process.env.EM_CACHE||join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
mkdirSync(dir,{recursive:false});
const save=(f,data)=>writeFileSync(join(dir,f),data,{flag:'wx'});
for(const file of ['before.cpp','before.wasm'])save(file,read(file));
save('after.cpp',code);
execFileSync(process.env.EMXX||'em++',['after.cpp',...flags,'-o','after.wasm'],{cwd:dir,env,stdio:'inherit'});
const builds={before:parent.builds.before,after:{sourceSha256:sha(code),wasmSha256:sha(readFileSync(join(dir,'after.wasm')))}};
const seeds=Array.from({length:50},(_,i)=>7125101+i);
save('coverage-build.json',JSON.stringify({parent,flags,builds,adaptiveReview:true,advanceCheck:true},null,2));
save('long-build.json',JSON.stringify({...parent,builds,seeds,adaptiveReview:true,versions:['初始基线 5 秒','动态复评版 5 秒'],
method:'从提前推进版出发，沿用合并版估值和原始计分。根据实测耗时动态保留 2 至 4 个候选，纯资源候选领先或接近领先时才补搜提前推进。独立常规复评至少完成 3 批后，仅在分差不确定且时间允许时追加同情景第二应手。50 个新开局交换座位，完整骰子行动含连锁选择共享 5 秒。'},null,2));
console.log(dir,builds);
