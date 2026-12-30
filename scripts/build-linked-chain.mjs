// Isolated experiment on the verified three-die search. Neither the live
// engine nor either historical match is rewritten by this builder.
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,realpathSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
assert(process.argv[2] && (process.argv.length===3 ||
  (process.argv.length===4 && ['--stock-value','--pooled-stock','--zero-early-stock'].includes(process.argv[3]))),
  'Usage: node scripts/build-linked-chain.mjs OUTPUT [--stock-value|--pooled-stock|--zero-early-stock]');
const zeroEarlyStock=process.argv[3]==='--zero-early-stock';
const pooledStock=process.argv[3]==='--pooled-stock';
const stockValue=pooledStock || zeroEarlyStock || process.argv[3]==='--stock-value';
const dir=resolve(process.argv[2]);
const base='outputs/triple-vs-5647a6f-5s-100-v1';
const original='outputs/linked-search-5647a6f-100-v1';
const read=(f,path=base)=>readFileSync(join(path,f));
const sum=x=>createHash('sha256').update(x).digest('hex');
const parent=JSON.parse(read('long-build.json'));
const metadata=JSON.parse(read('coverage-build.json'));
const old=JSON.parse(read('summary.json',original));
assert.equal(old.gamesVerified,100);
assert.equal(old.summaries.find(x=>x.role==='after').wins,72);
assert.equal(parent.builds.before.wasmSha256,'898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
assert.equal(parent.builds.after.wasmSha256,'e61ff265881f6cd02dfce5a8f931c56dd800a12ea01e21e54ed37c89b823ceda');
assert.equal(parent.builds.after.sourceSha256,'b04004fcbec41fcdb0a5c5c7c1d8c0f23f9f1b2c64ba620a266063c10543a142');
for(const side of ['before','after']) {
  for (const ext of ['wasm','cpp']) {
    const file=side+'.'+ext;
    assert.equal(sum(read(file)),parent.builds[side][ext==='cpp'?'sourceSha256':'wasmSha256']);
    if(side==='before')assert(read(file).equals(read(file,original)));
  }
}
assert.deepEqual(parent.budgets,{before:5000,after:5000});
assert.deepEqual(parent.difficulties,{before:'normal',after:'normal'});
const header=readFileSync('scripts/linked-chain.hpp','utf8');
let code=read('after.cpp').toString();
function replace(a,b){
 assert.equal(code.split(a).length,2,a);code=code.replace(a,()=>b);
}
function range(from,to,body){
 const a=code.indexOf(from),b=code.indexOf(to,a);
 assert(a>=0&&b>a,from);replace(code.slice(a,b),body);
}
replace('static std::array<int, 8> counters{};', 'static std::array<int, 16> counters{};');
replace('size_t review(const State &source,',header+'\nsize_t review(const State &source,');
replace('  diagnostics.linkedCandidates = int(candidates.size());',`  reconsider(source,trials,candidates,budget,width);
  for (const auto &c:candidates) trace[c.id].stage=2;
  diagnostics.linkedCandidates = int(candidates.size());`);
// Reserve a larger share for the new independent check on wide boards.
// The full search still uses the same deadline, including after a reveal.
replace('now >= begin + allowance * .58 || now + cost >= begin + allowance * .82',
        'now >= begin + allowance * .53 || now + cost >= begin + allowance * .72');
replace('  const double exploreUntil = start + .60 *', '  const double exploreUntil = start + .55 *');
range('  const auto challenger = race.challenger;', '\n}\n\n} // namespace linked',
  '  return verifyChains(source,trials,candidates,priors,race,canDeepen,budget,width,start);');
replace('  linked::counters = {};','  linked::counters = {};\n  linked::trace.clear();');
// Ask for additional already-completed chains. Keep the original selection
// order and quota for distinct first actions and scoring continuations.
replace('difficulty == 2 ? 192 : 128, candidateCount, initial,',
  'difficulty == 2 ? 192 : 128, diceSearch ? std::max(72,candidateCount+24) : candidateCount, initial,');
replace('  diagnostics.candidates = int(trials.size());',`  const size_t baseCount=trials.size();
  if (diceSearch) {
    linked::addChains(s,generated,salts,trials,admit);
    linked::trace.reserve(trials.size());
    for (size_t i=0;i<trials.size();++i)
      linked::trace.push_back({trials[i].plan.path,0,i>=baseCount,false});
  }
  diagnostics.candidates = int(trials.size());`);
replace('  diagnostics.selectedScoringCandidate = best >= ordinaryCount;',`  diagnostics.selectedScoringCandidate = best >= ordinaryCount && best < baseCount;
  if (diceSearch) {
    auto &selected=linked::trace[best];
    selected.stage=4;
    linked::counters[linked::RescuedWin]=selected.rescued;
    linked::counters[linked::ChainWin]=selected.extra;
  }`);
const chainHash=sum(code);
if (stockValue) {
  // Freeze the last chain policy and share the scoring rule with the
  // evaluator. Nothing about move generation, time or rollouts is retuned.
  assert.equal(chainHash,'51c75573442728d4e6d3f344769773057335de69062c4b663d1f3737dc8a00cb');
  const points='p.res[r] == 7 ? 2 : p.res[r] >= 3 ? 1 : 0';
  replace('std::array<int, 7> score(const State &s, int index) {',
    'int stockPoints(int amount) { return '+points.replaceAll('p.res[r]','amount')+'; }\n'+
    'std::array<int, 7> score(const State &s, int index) {');
  replace(points,'stockPoints(p.res[r])');
  range('// Retain the production rollout evaluator;', '  double investment =',
    readFileSync('scripts/linked-stock-value.hpp','utf8')+'\n');
  range('  return total(s, index) + std::min(1.0, remaining / 3.0) *','\n}\n// Planning balances',
    '  return base + stockPremium(p, scores[1], horizon) +\n'+
    '         horizon * (investment + lantern * remaining * .38 + garden);');
}
if (pooledStock) {
  const frozen='outputs/stock-chain-vs-5647a6f-5s-100-v1';
  assert.equal(sum(code),'76856a871ee141836c8d2309231d8beec446c164888f00ec90da417d57734587');
  assert.equal(code,read('after.cpp',frozen).toString());
  assert.equal(JSON.parse(read('summary.json',frozen)).summaries.find(x=>x.role==='after').wins,73);
  replace('int stockPoints(int amount)', 'int moneyPoints(int coins, int seals) { return (coins + seals) / 5; }\nint stockPoints(int amount)');
  replace('v[1] = (p.res[3] + p.res[4]) / 5;', 'v[1] = moneyPoints(p.res[3],p.res[4]);');
  const signature='double evaluate(const State &s, int index) {';
  replace(signature,readFileSync('scripts/linked-pooled-stock.hpp','utf8')+'\n'+signature);
  range('  double lantern = 0, garden = 0;', '\n}\n// Planning balances',
    '  return base + stockPremium(p, scores[1], horizon) +\n'+
    '         horizon * (investment + recurringValue(s,p,remaining,horizon));');
}
if (zeroEarlyStock) {
  assert.equal(sum(code),'76856a871ee141836c8d2309231d8beec446c164888f00ec90da417d57734587');
  replace('double effectValue(const State &s,',readFileSync('scripts/linked-zero-early-stock.hpp','utf8')+
    '\ndouble effectValue(const State &s,');
  replace('  auto val = [&](int id) { return effectValue(s, effects[id], p, depth + 1); };',
    `  const bool priced = priceStock(s);
  auto val = [&](int id) { return effectValue(s, effects[id], p, depth + 1); };
  auto unit = [&](int r) { return priced || r == 5 ? resourceValue(p,r) : 0.; };`);
  // Apply the same pricing to gains, nested rewards and costs. Affordability
  // still controls which non-resource effects are available.
  const start=code.indexOf('  switch (e.k)', code.indexOf('double effectValue('));
  const end=code.indexOf('// The score already includes unused inventory.', start);
  assert(start>0 && end>start);
  const block=code.slice(start,end);
  replace(block,block.replaceAll('resourceValue(p, ', 'unit(')
    .replace(': .1;', ': (priced ? .1 : 0.);')
    .replace('g.cost * .8','(priced ? g.cost * .8 : 0.)')
    .replace('y.cost * .7','(priced ? y.cost * .7 : 0.)')
    .replace('return e.a * .3;', 'return priced ? e.a * .3 : 0.;')
    .replace('v = std::max(v, val(domainRow(p.card, c)) + 2);',
      `{
        double bonus = priced ? 2. : 0.;
        if (!priced) {
          const int owner = &p == &s.players[0] ? 0 : 1;
          for (int id : visible(s,owner,c)) bonus += val(id);
        }
        v = std::max(v, val(domainRow(p.card,c)) + bonus);
      }`));
  replace('  return base + stockPremium(p, scores[1], horizon) +',
    `  const double stock = priceStock(s) ? stockPremium(p, scores[1], horizon)
                                     : -double(scores[1] + scores[2]);
  return base + stock +`);
  replace('  return total(s, seat) - total(s, 1 - seat);',
    '  return proposalScore(s, seat) - proposalScore(s, 1 - seat);');
}
const flags=metadata.flags.map(f=>f.startsWith('-sEXPORTED_FUNCTIONS=')?f.replace(']',',"_chain_path"]'):f);
const env={...process.env,EM_CACHE:process.env.EM_CACHE||join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
mkdirSync(dir,{recursive:false});
const save=(f,data)=>writeFileSync(join(dir,f),data,{flag:'wx'});
save('before.cpp',read('before.cpp',original));
save('before.wasm',read('before.wasm',original));
save('after.cpp',code);
execFileSync(process.env.EMXX||'em++',['after.cpp',...flags,'-o','after.wasm'],{cwd:dir,env,stdio:'inherit'});
const builds={before:parent.builds.before,after:{sourceSha256:sum(code),wasmSha256:sum(read('after.wasm',dir))}};
const stockMeta=stockValue ? {stockValue:true,chainHash,stockScale:.8,...(pooledStock && {pooledStock}),...(zeroEarlyStock && {zeroEarlyStock})} : {};
save('coverage-build.json',JSON.stringify({parent,flags,builds,extensionSha256:sum(header),...stockMeta},null,2)+'\n');
save('long-build.json',JSON.stringify({triple:true,chain:true,robust:false,...stockMeta,versions:['初始基线 5 秒',pooledStock?'未来收益合并版 5 秒':zeroEarlyStock?'前两轮资源零估值版 5 秒':stockValue?'资源重估版 5 秒':'链路三动版 5 秒'],
  budgets:parent.budgets,difficulties:parent.difficulties,seeds:parent.seeds,builds,
  method:'复用三动版的 50 个开局交换座位，对手为最初 72 胜对照的原始基线。双方标准档，每次完整行动共享 5 秒。链路三动版保留原三动应手策略，在首动作覆盖后增加同落点行动链，用独立情景复查初筛落选方案，再按时间和配对分差动态复验两至四条方案。'+
    (pooledStock?'以 73 胜版为基础，灯笼与花园同类资源按预计产出合计，使用持有价值曲线的增量估值。其余估值、搜索和终局计分保持不变。':zeroEarlyStock?'前两轮不估算库存、资源奖励与资源支出的分值，保留支付条件和实际行动收益。第三轮沿用资源重估版，终局按原规则计分。':stockValue?'资源重估版保留链路三动版搜索，将库存的未来用途估值下调 20%，与当前剩余得分取较大值。粮食、铁和珍珠母分别计算，钱币与印章合并计算，终局按原规则计分。':'')},null,2)+'\n');
console.log(dir,builds);
