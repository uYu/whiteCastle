import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const dir=resolve(process.argv[2]??'outputs/uct-policy-rollout-20261107/core');
const parentDir=resolve('outputs/uct-uniform-20261107/core');
const checkpoint=resolve('outputs/policy-overnight-20261105/checkpoints/generation-12694');
const sha=x=>createHash('sha256').update(x).digest('hex');
assert.ok(!existsSync(join(dir,'manifest.json')),'Preserve existing experiment');
const parent=JSON.parse(readFileSync(join(parentDir,'manifest.json'),'utf8'));
const original=readFileSync(join(parentDir,'uct-uniform.cpp'),'utf8');
assert.equal(sha(original),parent.sourceSha256);assert.equal(sha(readFileSync(join(parentDir,'after.wasm'))),parent.wasmSha256);
assert.equal(parent.wasmSha256,'9a0a1b8ccf1a5271e9f3cab8ff167380826f3e602035ac917e65ebd9e2a51246');
const modelBuild=JSON.parse(readFileSync(join(checkpoint,'wasm-build.json'),'utf8'));
const modelBytes=readFileSync(join(checkpoint,'policy-model.json')),modelSource=readFileSync(join(checkpoint,'policy-source.cpp'),'utf8');
assert.equal(sha(modelBytes),modelBuild.policyModelSha256);assert.equal(sha(modelSource),modelBuild.sourceSha256);
assert.equal(modelBuild.policyModelSha256,'6f427cb02e4a1ad53549fe322f2d6b4aeabc6002a59e32fd4074b21e6888cb30');
const extract=(source,start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a);assert.ok(a>=0&&b>a,start);return source.slice(a,b);};
const encoder=extract(modelSource,'// Included only in isolated training cores.','vector<Action> useful(');
const weights=extract(modelSource,'static constexpr int POLICY_VERSION=','// Isolated policy-training core.')
 .replace(/^static constexpr bool POLICY_DEDUP_DETERMINISTIC_ENDPOINTS=.*\n/m,'')
 .replace(/^static constexpr bool POLICY_ROOT_MEAN_EXP=.*\n/m,'');
const scorer=extract(modelSource,'constexpr int POLICY_D =','bool policyDraftStage(');
const boundaries=extract(modelSource,'bool policyDraftStage(','struct PolicyMacroBudget {')
 .replace('return turnDone(s,start)', 'return uniformDone(s,start)');
const header=readFileSync(new URL('./uct-policy-rollout.hpp',import.meta.url),'utf8');
let source=original;
function replace(a,b){assert.equal(source.split(a).length,2,a);source=source.replace(a,b);}
// Same rule predicates; expose the archived encoder's existing fast overloads.
replace(`bool canPlace(const State &s, int color, int side, int space) {
  if (space < 0 || space > 10)
    return false;
  Die d = getDie(s, color, side);`,`bool canPlace(const State &s, int color, const Die &d, int space) {
  if (space < 0 || space > 10)
    return false;`);
replace('int domainRow(int card, int color) {',`bool canPlace(const State &s, int color, int side, int space) {
  return canPlace(s, color, getDie(s, color, side), space);
}
int domainRow(int card, int color) {`);
replace('vector<int> visible(const State &s, int player, int color) {','int visibleCount(const State &s, int player, int color) {');
replace(`  return vector<int>(domain[color].begin(),
                     domain[color].begin() + std::min(n + 1, 6));`,`  return std::min(n + 1, 6);
}
vector<int> visible(const State &s, int player, int color) {
  return vector<int>(domain[color].begin(), domain[color].begin() + visibleCount(s, player, color));`);
replace('bool uniformRollout(State &s, double deadline, int &transitions, uint32_t &rng) {',
 encoder+'\n'+weights+'\n'+scorer+'\n'+boundaries+'\n'+header+`\nbool uniformRollout(State &s, double deadline, int &transitions, uint32_t &rng) {
  if (rolloutGuidedEnabled) return guidedTerminalRollout(s, deadline, transitions, rng);`);
replace('  uniformTrace = {};','  uniformTrace = {};\n  policyRolloutTrace = {};');
replace('  readGlobals();','  featureBoardReady = false;\n  readGlobals();');
replace('(op > 2 && op != 13)', '(op > 2 && op != 13 && op != 14 && op != 15)');
replace('  } else if (op == 2) {', `  } else if (op == 15) {
    int length = get();
    if (length < 1 || length > 80) return -3;
    vector<Action> path;
    for (int i = 0; i < length; i++) path.push_back({get(), get(), get(), get(), get()});
    if (invalid || ri != ilen) return -3;
    const PublicFeatureFacts facts(s);
    put(policyLogit(policyStateHidden(PublicFeatureEncoder(s, s.actor, facts)), PolicyActionFeatures(path)));
  } else if (op == 2) {`);
replace(`    int totalBudget = get();
    if (invalid || totalBudget < 0 || totalBudget > 10000 || ri != ilen) return -3;`,
 `    int totalBudget = get();
    int mode = op == 14 ? get() : 0;
    if (invalid || totalBudget < 0 || totalBudget > 10000 || mode < 0 || mode > 1 || ri != ilen) return -3;
    if (rolloutConfiguredMode >= 0 && rolloutConfiguredMode != mode) return -3;
    rolloutConfiguredMode = mode; rolloutGuidedEnabled = mode == 1;`);
replace('    writeUniformTrace(action, nodes, wc_now() - start);',
 '    writeUniformTrace(action, nodes, wc_now() - start);\n    if (op == 14) writePolicyRolloutTrace();');
// The UCT tree and executable-plan extraction are copied without changes.
const treePart=s=>extract(s,'struct UniformEdge {','bool uniformRollout(');
assert.equal(extract(source,'struct UniformEdge {','// Included only in isolated training cores.'),treePart(original));
const searchPart=s=>extract(s,'Action uniformSearch(','void writeUniformTrace(').replace('  policyRolloutTrace = {};\n','');
assert.equal(searchPart(source),searchPart(original));
for(const forbidden of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'rankNodes(', 'positionValue('])assert.ok(!source.includes(forbidden));
mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'uct-policy-rollout.cpp'),source);writeFileSync(join(dir,'policy-model.json'),modelBytes);
const compiler=process.env.EMXX??'em++',flags=parent.flags;
const env={...process.env,EM_CACHE:process.env.EM_CACHE??join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const result=spawnSync(compiler,[join(dir,'uct-policy-rollout.cpp'),...flags,'-o',join(dir,'after.wasm')],{env,stdio:'inherit'});
if(result.error)throw result.error;assert.equal(result.status,0);
writeFileSync(join(dir,'manifest.json'),JSON.stringify({...parent,operation:14,diagnosticVersion:'2+rollout-v1',
 sourceSha256:sha(source),wasmSha256:sha(readFileSync(join(dir,'after.wasm'))),parentUctSourceSha256:sha(original),parentUctWasmSha256:parent.wasmSha256,
 headerSha256:sha(header),modelSha256:sha(modelBytes),modelSourceSha256:sha(modelSource),encoderSha256:sha(encoder),scorerSha256:sha(scorer),
 algorithm:'Atomic-action UCT with selectable uniform or frozen policy-guided whole-prefix terminal rollout',
 uctTreeAndSearchUnchanged:true,rollout:'Mode0 original uniform atomic rollout; mode1 four IID uniform public-prefix proposals, frozen network softmax T=1, both actors',
 proposalBoundary:'Complete current macro or first reveal, whichever occurs first; no hidden endpoint feature; duplicates retained',
 proposalCount:4,temperature:1,modelTraining:'None; generation 12694 frozen',
 limitations:'Proposal distribution differs from original heuristic beam training pool; this is a controlled rollout transfer experiment, not a claim of an atomic-action trained model',
 inferenceCost:'All proposal transitions, public encoding and model inference charged to the shared action deadline'},null,2)+'\n');
console.log(join(dir,'after.wasm'));
