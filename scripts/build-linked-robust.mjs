// Isolated experiment on the verified three-die search. Neither the live
// engine nor either historical match is rewritten by this builder.
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,realpathSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
assert(process.argv[2],'Usage: node scripts/build-linked-robust.mjs OUTPUT');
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
const header=readFileSync('scripts/linked-robust.hpp','utf8');
let code=read('after.cpp').toString();
function replace(a,b){
 assert.equal(code.split(a).length,2,a);code=code.replace(a,()=>b);
}
function range(from,to,body){
 const a=code.indexOf(from),b=code.indexOf(to,a);
 assert(a>=0&&b>a,from);replace(code.slice(a,b),body);
}
replace('Choice propose(const State &s, SearchBudget &budget, int width)', 'Choice propose(const State &s, SearchBudget &budget, int width, bool wide)');
replace('auto plans = planTurn(planning, width, 5, local, nullptr, &contrast);',
  'auto plans = planTurn(planning, width, wide ? std::max(12,int(legal(s).size())+3) : 5, local, nullptr, &contrast);');
replace('struct Candidate {','struct Candidate {\n  std::unordered_map<uint64_t,size_t> adapted;');
replace('static std::array<int, 8> counters{};', 'static std::array<int, 16> counters{};');
replace('struct Observation : Sample {',`struct Observation : Sample {
  int replyRank=0, replyCode=-1, nextCode=-1;
  bool trained=false, adaptive=false;`);
replace('// Horizon counts complete dice',header+'\n// Horizon counts complete dice');
replace('    auto it = candidate.choices.find(key);',`    const bool firstReply = seat!=actor && n.phase==Turn && sample.replyCode<0;
    const bool firstFollow = seat==actor && n.phase==Turn && before==start+1 && sample.nextCode<0;
    auto it = candidate.choices.find(key);`);
replace('      transient = propose(n, budget, width * 3);',`      transient = propose(n,budget,width*3,firstReply);
      if (firstReply) diversify(transient);`);
range('      // Test a second public reply only once','      if (seat == actor && before > start && arm->visits)',`      if (firstReply) {
        arm=&replyFor(menu,challenge ? counters[Validate] : 0,sample.replyRank);
        sample.differentReply=sample.replyRank>0;
        sample.trained=arm->visits>0;
      }
      if (firstFollow && sample.replyCode>=0) {
        if (!bestFollow(n,menu,budget,width,arm,candidate,key)) return false;
        sample.adaptive=true;
      }
`);
replace('      Arm &chosen = menu.select();','      Arm &chosen = firstReply ? exploreReply(menu) : menu.select();');
replace('    for (const auto &a : arm->path) {',`    if(firstReply)sample.replyCode=placement(*arm);
    if(firstFollow)sample.nextCode=placement(*arm);
    for (const auto &a : arm->path) {`);
replace('  const double exploreUntil = start + .60 *', '  const double exploreUntil = start + .50 *');
replace('  Evidence main, alternate;', '  Evidence paired;\n  ReplyProfile profiles[2];');
replace('    const bool challenge = counters[Validate] % 3 == 2;', '    const bool challenge = counters[Validate] % 2 == 1;');
replace('    (switched ? alternate : main).add(pair[1].margin-pair[0].margin);',`    profiles[0].record(pair[0]); profiles[1].record(pair[1]);
    paired.add(pair[1].margin-pair[0].margin);`);
range('  if (diagnostics.linkedWorlds < 3) return incumbent;','  diagnostics.linkedChanged = change;',`  bool change = counters[Train]>=3 && exploratory;
  if (paired.n>=3) {
    // Only paired scores enter the uncertainty estimate. Penalize dependence
    // on a favourable response symmetrically, including for the incumbent.
    const double regular=paired.lower();
    const double adjustment=.35*(profiles[1].downside()-profiles[0].downside());
    change=regular-adjustment>0.;
    counters[RiskAdjusted]=change!=(regular>0.);
    counters[Reversed]=change!=exploratory;
  }
  selectedForecast=profiles[change ? 1 : 0].counts;
`);
replace('  linked::counters = {};','  linked::counters = {};\n  linked::selectedForecast = {};');
const flags=metadata.flags.map(f=>f.startsWith('-sEXPORTED_FUNCTIONS=')?f.replace(']',',"_robust_count"]'):f);
const env={...process.env,EM_CACHE:process.env.EM_CACHE||join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
mkdirSync(dir,{recursive:false});
const save=(f,data)=>writeFileSync(join(dir,f),data,{flag:'wx'});
save('before.cpp',read('before.cpp',original));
save('before.wasm',read('before.wasm',original));
save('after.cpp',code);
execFileSync(process.env.EMXX||'em++',['after.cpp',...flags,'-o','after.wasm'],{cwd:dir,env,stdio:'inherit'});
const builds={before:parent.builds.before,after:{sourceSha256:sum(code),wasmSha256:sum(read('after.wasm',dir))}};
save('coverage-build.json',JSON.stringify({parent,flags,builds,extensionSha256:sum(header)},null,2)+'\n');
save('long-build.json',JSON.stringify({triple:true,robust:true,versions:['初始基线 5 秒','稳健三动版 5 秒'],
  budgets:parent.budgets,difficulties:parent.difficulties,seeds:parent.seeds,builds,
  method:'复用三动版的 50 个开局交换座位，对手为最初 72 胜对照的原始基线。双方标准档，每次完整行动共享 5 秒。稳健三动版只复验两条候选，轮换对手应手并根据新局面选择续着。按配对终局净分与不同应手下的收益下降幅度选行动。'},null,2)+'\n');
console.log(dir,builds);
