import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
assert.equal(process.argv.length,3,'Usage: node scripts/build-linked-advance.mjs OUTPUT');
const dir=resolve(process.argv[2]);
const base='outputs/pooled-stock-chain-vs-5647a6f-5s-100-v1';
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
const header=readFileSync('scripts/linked-advance.hpp','utf8');
let code=read('after.cpp').toString();
assert.equal(sha(code),'15df9ee6b0a1c3b4572da1d6747852caae983eb03b665f63b41b883f88b2b79d');
function edit(a,b){assert.equal(code.split(a).length,2,a);code=code.replace(a,()=>b);}
edit('static std::array<int, 16> counters{};', 'static std::array<int, 24> counters{};');
edit('struct Duel {',header+'\nstruct Duel {');
edit('  bool differentReply = false;', '  bool differentReply = false, differentSpot = false;');
edit('             bool challenge, Observation &sample) {','             bool challenge, Observation &sample, bool distinct = false) {');
edit('        arm = &recommend(menu, arm);',`        const Arm *second=&recommend(menu,arm);
        if (distinct) {
          auto spot=[](const Arm &a){
            for(const auto &x:a.path) if(x.t==PlaceA)return x;
            return Action{};
          };
          const auto first=spot(*arm);
          double top=-1e99;
          for(const auto &reply:menu.arms) {
            if(spot(reply)==first || spot(reply).t!=PlaceA) continue;
            const double v=reply.visits ? reply.sum/reply.visits-4./std::sqrt(double(reply.visits)) : -1e10;
            if(v>top){ top=v;second=&reply; }
          }
          sample.differentSpot=spot(*second).t==PlaceA && !(spot(*second)==first);
        }
        arm=second;`);
edit('int width,double start) {','int width,double start,size_t guard) {');
edit('  vector<size_t> active{0,race.challenger};',`  vector<size_t> active{0,race.challenger};
  // One reserved deployment and its stock comparator reach independent
  // validation even when training put a different plan first.
  const bool duel=guard<choices.size();
  if(duel) {
    auto keep=[&](size_t i){
      if(std::find(active.begin(),active.end(),i)==active.end())active.push_back(i);
    };
    keep(guard);
    if(!stockOnly(s,trials[choices[0].id]) && !stockOnly(s,trials[choices[race.challenger].id]))
      for(size_t i=1;i<choices.size();++i)
        if(stockOnly(s,trials[choices[i].id])){keep(i);break;}
  }`);
edit('    if (b.index!=race.challenger && b.mean+1.25*b.err+1.>=lower)',
     '    if (std::find(active.begin(),active.end(),b.index)==active.end() && b.mean+1.25*b.err+1.>=lower)');
edit('  Duel pairs[5][5]{};',`  Duel pairs[5][5]{};
  Evidence replyChange[5]{};`);
edit('    const bool challenge=counters[Validate]%3==2;', '    const bool challenge=!duel && counters[Validate]%3==2;');
edit('    Observation batch[5];','    Observation batch[5],alternateBatch[5];');
edit('    ++counters[Validate];',`    // Each paired test holds the hidden world fixed. Choose the alternate
    // reply from public recommendations, never from the realized future.
    if(duel) {
      for(auto i:active) {
        auto &c=choices[i];
        if(!examine(sampleHidden(s,salt),s,trials[c.id],c,budget,width,
                    depth,true,true,alternateBatch[i],true)){complete=false;break;}
      }
      if(!complete)break;
      ++counters[ReplyPairs];
      counters[Protected]=1;
    }
    ++counters[Validate];`);
edit('      alternate |= batch[i].differentReply;',`      alternate |= batch[i].differentReply;
      if(duel) {
        recordBranches(alternateBatch[i]);
        alternate |= alternateBatch[i].differentReply;
        counters[DifferentLanding]+=alternateBatch[i].differentSpot;
        replyChange[i].add(alternateBatch[i].margin-batch[i].margin);
      }`);
edit('        if (i==leader) return false;',`        if (i==leader || (duel && (i==guard || stockOnly(s,trials[choices[i].id])))) return false;`);
edit('      const auto score=pairs[i][0].lower();',`      // Estimate the opportunity offered to the opponent across paired
      // samples, not by choosing a clairvoyant best reply in each world.
      auto risk=[&](size_t k) {
        const auto &e=replyChange[k];
        return e.n>=3 ? std::min(0.,e.mean()+e.error()) : 0.;
      };
      const auto score=pairs[i][0].lower()+risk(i)-risk(0);`);
edit('  diagnostics.linkedChanged=winner!=0;',`  counters[ProtectedWin]=counters[Protected] && winner==guard;
  diagnostics.linkedChanged=winner!=0;`);
edit('size_t review(const State &source, const vector<Trial> &trials, size_t incumbent,\n              SearchBudget &budget, int width) {',
`template<class Admit>
size_t review(const State &source, vector<Trial> &trials, size_t incumbent,
              SearchBudget &budget, int width,Admit admit) {`);
edit('  reconsider(source,trials,candidates,budget,width);',`  reconsider(source,trials,candidates,budget,width);
  const auto guard=reserveAdvance(source,trials,candidates,budget,width,admit);`);
edit('priors,race,canDeepen,budget,width,start);','priors,race,canDeepen,budget,width,start,guard);');
edit('linked::review(s, trials, best, budget, difficulty == 2 ? 24 : 16);',
     'linked::review(s, trials, best, budget, difficulty == 2 ? 24 : 16,admit);');
const env={...process.env,EM_CACHE:process.env.EM_CACHE||join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
mkdirSync(dir,{recursive:false});
const save=(f,data)=>writeFileSync(join(dir,f),data,{flag:'wx'});
for(const file of ['before.cpp','before.wasm'])save(file,read(file));
save('after.cpp',code);
execFileSync(process.env.EMXX||'em++',['after.cpp',...flags,'-o','after.wasm'],{cwd:dir,env,stdio:'inherit'});
const builds={before:parent.builds.before,after:{sourceSha256:sha(code),wasmSha256:sha(readFileSync(join(dir,'after.wasm')))}};
save('coverage-build.json',JSON.stringify({parent,flags,builds,extensionSha256:sha(header),advanceCheck:true},null,2));
save('long-build.json',JSON.stringify({...parent,builds,advanceCheck:true,versions:['初始基线 5 秒','提前推进版 5 秒'],
method:'从 5 秒合并版出发，保留估值、三动搜索和原始计分。对纯拿资源候选预测下一动目标，补搜当前可达链，保护直接推进方案进入复评，在相同情景下比较常规与不同落点的应手。沿用 50 个开局交换座位，每次完整骰子行动及连锁选择共享 5 秒。'},null,2));
console.log(dir,builds);
