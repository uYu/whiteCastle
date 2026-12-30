// Isolated search experiment. Keep the UI, rollout policy, state transition,
// score, clock and all frozen matches untouched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const contrast = process.argv[3] === '--contrast';
const triple = contrast || process.argv[3] === '--triple';
assert(process.argv[2] && (!process.argv[3] || triple),
  'Usage: node scripts/build-linked-coverage.mjs OUTPUT [--triple|--contrast [OLD_MATCH]]');
const out=resolve(process.argv[2]);
const manifest=JSON.parse(readFileSync('native/wasm-build.json'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const baseline=readFileSync(manifest.source,'utf8');
const bytes=readFileSync(manifest.target);
assert.equal(sha(baseline),manifest.sourceSha256);
assert.equal(sha(bytes),manifest.wasmSha256);
let candidate=baseline;
function replace(from,to) {
  assert.equal(candidate.split(from).length,2,'Expected one source anchor: '+from);
  candidate=candidate.replace(from,()=>to);
}

// The extra proposal is selected by the real seven-part score, not a
// preference for any named action. The normal planner gets first choice.
replace('vector<Node> planTurn(const State &start,',`static std::array<int, 6> coverage{};
extern "C" int coverage_stat(int i) {
  return i >= 0 && i < int(coverage.size()) ? coverage[i] : -1;
}
double realized(const State &s, int seat) {
  return total(s, seat) - total(s, 1 - seat);
}
vector<Node> planTurn(const State &start,`);
replace('vector<Node> *scoring = nullptr) {',
        'vector<Node> *scoring = nullptr, vector<Node> *contrast = nullptr) {');
// Reward orders may commute. Preserve the identity of the first move through
// the root beam, deduplicating equivalent payment orders within that move.
// Do not expand the much more frequent default rollouts.
replace('  int index = start.actor;',`  int index = start.actor;
  auto chainKey = [scoring](const State &state, const Action &root) {
    auto key = positionHash(state);
    if (scoring) {
      for (int value : {root.t, root.a, root.b, root.c, root.d}) key = mix(key, value);
    }
    return key;
  };`);
replace('seen.insert(positionHash(next))','seen.insert(chainKey(next, node.root))');
const finish = 'seen.insert(positionHash(n.s))';
assert.equal(candidate.split(finish).length,3);
candidate=candidate.replaceAll(finish,'seen.insert(chainKey(n.s, n.root))');
replace('  rankNodes(finished);',`  rankNodes(finished);
  if (contrast && !finished.empty()) {
    const Node *best = &finished.front();
    double high = realized(best->s, index);
    for (const auto &n : finished) {
      const double points = realized(n.s, index);
      if (points > high) { high = points; best = &n; }
    }
    if (best != &finished.front()) contrast->push_back(*best);
  }`);
replace('  auto plans = planTurn(planning, width, 5, local);',`  vector<Node> contrast;
  auto plans = planTurn(planning, width, 5, local, nullptr, &contrast);
  ++coverage[0];
  if (!contrast.empty()) {
    const auto &path = contrast.front().path;
    auto match = std::find_if(plans.begin(), plans.end(),
        [&](const Node &p) { return p.path == path; });
    if (match == plans.end()) {
      ++coverage[1];
      plans.insert(plans.begin() + 1, std::move(contrast.front()));
    } else if (match > plans.begin() + 1) {
      std::rotate(plans.begin() + 1, match, match + 1);
    }
  }`);
// Give the first two replies a chance to be revisited before widening.
// A path is still truncated at the next public reveal in propose().
replace(`    for (auto &a : arms) {
      if (!a.visits) return a;
      visits += a.visits;
    }`,`    for (auto &a : arms) visits += a.visits;
    size_t exposed = std::min<size_t>(arms.size(), 2 + visits / 3);
    for (size_t i = 0; i < exposed; ++i)
      if (!arms[i].visits) return arms[i];`);
replace('return *std::max_element(arms.begin(), arms.end(),',
        'return *std::max_element(arms.begin(), arms.begin() + exposed,');
// Keep the original five-slot quota. Preserve the incumbent and contrasting
// main-action proposal. Use a spare slot for an equally sampled but higher
// realized score before filling with ordinary diverse actions.
replace('vector<Candidate> shortlist(const vector<Trial> &trials, size_t incumbent)',
        'vector<Candidate> shortlist(const vector<Trial> &trials, size_t incumbent, const State &source)');
replace('  for (bool distinct : {true, false}) {',`  size_t extra = incumbent;
  const auto n = trials[incumbent].outcomes.size();
  double best = realized(trials[incumbent].plan.s, source.actor);
  for (size_t i : ranked) {
    if (trials[i].outcomes.size() != n || !turnDone(trials[i].plan.s, source)) continue;
    const double points = realized(trials[i].plan.s, source.actor);
    if (points > best) { extra = i; best = points; }
  }
  if (extra != incumbent && std::none_of(result.begin(), result.end(),
      [&](const Candidate &c) { return c.id == extra; })) {
    result.emplace_back(extra);
    coverage[2] = int(result.size());
  }
  for (bool distinct : {true, false}) {`);
replace('auto candidates = shortlist(trials, incumbent);',
        'auto candidates = shortlist(trials, incumbent, source);');
replace('  diagnostics.linkedChanged = best != incumbent;',`  if (coverage[2] && best == candidates[coverage[2] - 1].id) coverage[3] = 1;
  diagnostics.linkedChanged = best != incumbent;`);
// Wide initial positions can spend the last part of the allowance on an
// incomplete screening batch. Reallocate it to paired replies. The three
// complete review batches required before changing a plan are unchanged.
replace('  diagnostics = {};','  diagnostics = {};\n  coverage = {};');
replace('      // Common random numbers: every candidate sees the same sampled decks and',
        '      const double batchStart = diceSearch ? wc_now() : 0;\n      // Common random numbers: every candidate sees the same sampled decks and');
replace(`      if (diceSearch && diagnostics.worlds >= 3 && wc_now() >= begin + allowance * .58)
        break;`,`      if (diceSearch && diagnostics.worlds >= 2) {
        const double now = wc_now();
        const double cost = (now - batchStart) * active.size() / batch.size();
        if (now >= begin + allowance * .58 || now + cost >= begin + allowance * .82) {
          coverage[4] = diagnostics.worlds == 2;
          break;
        }
      }`);
replace('    if (diagnostics.worlds >= 3 && !budget.exhausted())',
        '    if (diagnostics.worlds >= 2 && !budget.exhausted())');
replace('    if (stored) sample.decisions.push_back({&arm, seat});',
        '    if (stored && arm.visits > 0) ++coverage[5];\n    if (stored) sample.decisions.push_back({&arm, seat});');

let reference=baseline, referenceBytes=bytes, tripleVersion;
if (triple) {
  const root=resolve(process.argv[4] || 'outputs/linked-search-5647a6f-100-v1');
  const load=f=>readFileSync(join(root,f));
  const prior=JSON.parse(load('protocol.json'));
  const verified=JSON.parse(load('summary.json'));
  const old=JSON.parse(load('before-build.json'));
  assert.equal(verified.gamesVerified,100);
  assert.equal(verified.summaries.find(s=>s.role==='after').wins,72);
  assert.equal(prior.config.difficulty,'normal');
  assert.equal(prior.completeDieBudgetMs,5000);
  assert.equal(prior.hashes.after,manifest.wasmSha256);
  reference=load('before.cpp').toString();
  referenceBytes=load('before.wasm');
  assert.equal(sha(reference),old.sourceSha256);
  assert.equal(sha(referenceBytes),old.wasmSha256);
  assert.equal(old.wasmSha256,prior.hashes.before);
  assert.equal(old.wasmSha256,'898039d0d486091735895c72e5e45a0ce0d13353f9bbb690aeecc850608137f4');
  let extension=readFileSync('scripts/linked-triple.hpp','utf8');
  if (contrast) {
    // Track the outcome of each full public path while the planner already
    // walks it for cache keys. This is a comparison group, never a reward.
    replace('struct Trial {','struct Trial {\n  bool pure = false;');
    replace('      bool publicPrefix = true;',`      bool publicPrefix = true, gained = false;`);
    replace('        expected = advance(std::move(expected), a);',`
        const auto previous = expected.players[index].res;
        expected = advance(std::move(expected), a);
        for (int k=0; k<5; ++k)
          gained |= expected.players[index].res[k] > previous[k];`);
    replace('      trials.push_back(std::move(trial));',`      const auto &before = s.players[index], &after = expected.players[index];
      trial.pure = publicPrefix && gained && !trial.mainAction && turnDone(expected,s)
          && after.res[5] <= before.res[5] && after.influence <= before.influence
          && after.card == before.card && after.lantern.size() == before.lantern.size()
          && s.favors == expected.favors;
      trials.push_back(std::move(trial));`);
    extension='#define WC_LINKED_CONTRAST\n'+extension.replace('#include "linked-contrast.hpp"',
      ()=>readFileSync('scripts/linked-contrast.hpp','utf8'));
  }
  const begin=candidate.indexOf('// Finish the proposed die, then follow the real actor order');
  const shortlist=candidate.indexOf('vector<Candidate> shortlist(',begin);
  const review=candidate.indexOf('size_t review(',shortlist);
  const end=candidate.indexOf('} // namespace linked',review);
  assert(begin>0 && shortlist>begin && review>shortlist && end>review);
  candidate=candidate.slice(0,begin)+candidate.slice(shortlist,review)+extension+'\n'+candidate.slice(end);
  replace('  coverage = {};','  coverage = {};\n  linked::counters = {};');
  tripleVersion={baseline:old,extensionSha256:sha(extension)};
}
const exportsSuffix=triple?',"_coverage_stat","_triple_stat"]':',"_coverage_stat"]';
const flags=manifest.flags.map(f=>f.startsWith('-sEXPORTED_FUNCTIONS=')?f.replace(']',exportsSuffix):f);
const env={...process.env,EM_CACHE:process.env.EM_CACHE || join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
mkdirSync(out,{recursive:false});
const save=(f,v)=>writeFileSync(join(out,f),v,{flag:'wx'});
save('before.wasm',referenceBytes);
save('before.cpp',reference);
save('after.cpp',candidate);
execFileSync(process.env.EMXX || 'em++',['after.cpp',...flags,'-o','after.wasm'],{cwd:out,env,stdio:'inherit'});
const wasm=sha(readFileSync(join(out,'after.wasm')));
save('coverage-build.json',JSON.stringify({parent:manifest,flags,source:sha(candidate),wasm,tripleVersion},null,2)+'\n');
save('long-build.json',JSON.stringify({
  ...(triple && {triple:true}),
  ...(contrast && {contrast:true}),
  versions:triple?['初始基线 5 秒',contrast?'衔接改进版 5 秒':'三动版 5 秒']:['原衔接 5 秒','实验衔接 5 秒'],budgets:{before:5000,after:5000},
  difficulties:{before:'normal',after:'normal'},seeds:Array.from({length:50},(_,i)=>(triple?6123901:6123801)+i),
  builds:{before:{sourceSha256:sha(reference),wasmSha256:sha(referenceBytes)},after:{sourceSha256:sha(candidate),wasmSha256:wasm}},
  method:contrast?'以最初 72 胜对照的 5647a6f 为基线，复用上轮三动版的 50 个开局换座。双方标准档，每次完整骰子行动与连锁选择共享 5 秒。保留不同类型的行动链到复验，跨轮出现新局面时重新比较续着。纯拿资源和推进人物的候选在相同情景下比较七项终局分差。':
    triple?'以最初 72 胜对照里的 5647a6f 为基线，双方均为标准档，每次完整骰子行动和连锁选择共享 5 秒。三动版对接近或不确定的选择加深到己方第三动，再固定双方策略，在新情景下比较两条入围走法，并检验对手的另一种应手。双方都用七项实分结算。':
    '双方使用标准档，每次完整骰子行动与连锁选择共享 5 秒。实验方在首动作内去重，保留实分更高的候选链，按重复访问逐步扩大应手比较，并根据整批耗时为复评预留时间。双方沿用七项终局计分。'
},null,2)+'\n');
console.log('Built',out);
