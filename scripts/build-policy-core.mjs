import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const dir=resolve(process.argv[2]);
const simd=process.argv.slice(3).includes('--simd');
assert.ok(!existsSync(join(dir,'archive-validation.json')),'Build in a fresh training directory');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
let source=readFileSync(join(dir,'baseline-source.cpp'),'utf8');
const baseline=JSON.parse(readFileSync(join(dir,'baseline-build.json'),'utf8'));
assert.equal(hash(source),baseline.sourceSha256,'Frozen baseline source does not match its manifest');
const modelBytes=readFileSync(join(dir,'policy-model.json'));
const model=JSON.parse(modelBytes);
const candidateArguments=process.argv.slice(3).filter(arg=>arg.startsWith('--candidate-policy='));
assert.ok(candidateArguments.length<=1,'Specify --candidate-policy only once');
const candidatePolicy=candidateArguments[0]?.slice('--candidate-policy='.length)??model.candidatePolicy??'prefix-v1';
assert.ok(['prefix-v1','root-deterministic-endpoint-v1'].includes(candidatePolicy),'Unsupported candidate policy');
const probabilityArguments=process.argv.slice(3).filter(arg=>arg.startsWith('--probability-policy='));
assert.ok(probabilityArguments.length<=1,'Specify --probability-policy only once');
const probabilityPolicy=probabilityArguments[0]?.slice('--probability-policy='.length)??model.probabilityPolicy??'flat-v1';
assert.ok(['flat-v1','root-mean-exp-v1'].includes(probabilityPolicy),'Unsupported probability policy');
assert.deepEqual(model.architecture,[4096,512,16,1]);
assert.equal(model.featureVersion,3);
assert.ok([1,2].includes(model.policyVersion),'Unsupported policy version');
const interaction=model.policyVersion===2;
if(interaction) {
  assert.equal(model.head,'bilinear-tanh','policyVersion 2 requires the bilinear-tanh head');
  assert.ok(Number.isFinite(model.scoreScale)&&model.scoreScale>0,'Policy scoreScale must be finite and positive');
}
function number(value){assert.ok(Number.isFinite(value)&&Number.isFinite(Math.fround(value)),'Nonfinite or out-of-range policy parameter');return value.toExponential(8)+'f';}
function vector(values,length){assert.ok(Array.isArray(values)&&values.length===length,'Invalid policy vector shape');return values.map(number).join(',');}
function matrix(values,rows,columns){assert.ok(Array.isArray(values)&&values.length===rows,'Invalid policy matrix shape');return values.map(v=>'{'+vector(v,columns)+'}').join(',');}
const weights=`
static constexpr int POLICY_VERSION=${model.policyVersion};
static constexpr double POLICY_SCORE_SCALE=${interaction?model.scoreScale.toExponential(16):'1.0'};
static constexpr bool POLICY_DEDUP_DETERMINISTIC_ENDPOINTS=${candidatePolicy==='root-deterministic-endpoint-v1'};
static constexpr bool POLICY_ROOT_MEAN_EXP=${probabilityPolicy==='root-mean-exp-v1'};
static constexpr float PWS[4096][16]={${matrix(model.ws,4096,16)}};
static constexpr float PWA[512][16]={${matrix(model.wa,512,16)}};
static constexpr float PB1[16]={${vector(model.b1,16)}};
static constexpr float PW2[16]={${vector(model.w2,16)}};
static constexpr float PB2=${number(model.b2)};
`;
function replace(before,after){assert.equal(source.split(before).length,2,`Unexpected policy source anchor: ${before}`);source=source.replace(before,after);}
// Reuse the public v3 state encoder and C++ legality queries. No value-model
// prediction or learned terminal-value weights are linked into this core.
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
  return vector<int>(domain[color].begin(),
                     domain[color].begin() + visibleCount(s, player, color));`);
const encoder=readFileSync(new URL('./value-neural-encoder.hpp',import.meta.url),'utf8');
const policy=readFileSync(new URL('./policy-core.hpp',import.meta.url),'utf8');
replace('vector<Action> useful(',encoder+'\nvector<Action> useful(');
replace('extern "C" {\nint abi_version()',weights+'\n'+policy+'\nextern "C" {\nint abi_version()');
replace('op > 3','op > 9 || (op >= 5 && op <= 8)');
replace('  readGlobals();','  featureBoardReady = false;\n  readGlobals();');
replace('  } else if (op == 2) {',`  } else if (op == 9) {
    runPolicy(s);
  } else if (op == 4) {
    put(LEARN_D); put(LEARN_FEATURE_VERSION);
    const PublicFeatureFacts facts(s);
    for (int p = 0; p < 2; ++p) {
      for (int n : facts.scores[p]) put(n);
      for (float x : PublicFeatureEncoder(s, p, facts).x) put(x);
    }
  } else if (op == 2) {`);
const sourcePath=join(dir,'policy-source.cpp'),target=join(dir,'after.wasm');
writeFileSync(sourcePath,source);
const flags=baseline.flags.map(flag=>{
  const prefix='-sEXPORTED_FUNCTIONS=';
  if(!flag.startsWith(prefix))return flag;
  const names=JSON.parse(flag.slice(prefix.length));
  if(!names.includes('_reset_policy_core'))names.push('_reset_policy_core');
  return prefix+JSON.stringify(names);
});
if(simd)flags.push('-msimd128');
const compilerExe=process.env.EMXX??'em++';
const env={...process.env,EM_CACHE:process.env.EM_CACHE??join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const version=spawnSync(compilerExe,['--version'],{env,encoding:'utf8'});
if(version.error)throw version.error;
assert.equal(version.status,0,version.stderr);
const compiled=spawnSync(compilerExe,[sourcePath,...flags,'-o',target],{env,stdio:'inherit'});
if(compiled.error)throw compiled.error;
assert.equal(compiled.status,0);
const manifest={
  ...baseline,source:sourcePath,target,sourceSha256:hash(source),wasmSha256:hash(readFileSync(target)),
  compiler:version.stdout.split('\n')[0],flags,architecture:model.architecture,
  featureVersion:3,policyVersion:model.policyVersion,policyDiagnosticVersion:1,
  candidatePolicy,probabilityPolicy,
  head:interaction?model.head:'additive-relu',
  ...(interaction&&{scoreScale:model.scoreScale}),
  policyModelSha256:hash(modelBytes),policySourceSha256:hash(policy),stateEncoderSha256:hash(encoder),
  strategy:'Direct candidate policy; C++ public-prefix generation, scoring, stable softmax and sampling',
  candidateGenerator:'Frozen default generic beam; all legal first actions reserved; stop before using newly revealed information',
  candidateLimits:'Per-root terminal prefix retention max(4,floor(count/roots)+2); ABI-safe prefix length min(80,floor((floor((CAP-15-8192)/count)-7)/15)); longer prefixes remain partial',
  candidateEquivalence:candidatePolicy==='root-deterministic-endpoint-v1'
    ? 'Same complete Action root and boundary 1, with length-delimited exact public rules endpoint equality after hash match; first retained representative; no chance-boundary merging; disabled with reward-confirmation thresholds; keys bounded by retained finished count'
    : 'Exact action prefixes only',
  probabilityNormalization:probabilityPolicy==='root-mean-exp-v1'
    ? 'For T>0: P(i) proportional to exp(rawLogit_i/T) divided by count of candidates with the same complete Action root; T=0 keeps raw-logit greedy and first tie; output logits remain raw'
    : 'Flat candidate softmax; T=0 keeps raw-logit greedy and first tie',
  policyInputs:'Current actor public state sparse4096 plus public action prefix signed-hash sparse512; no endpoint state inputs',
  actionHashing:'v1: PublicFeatureEncoder::key; root0x504f4c49, step, field0..4, integer value; signed Murmur finalizer; length/80 at root0x504c454e',
  budget:'Shared totalMacroBudgetMs across seed/round/turn/draft-ordinal, including transient Actor choices; no extension on repeated calls',
  ...(simd&&{inferenceTarget:'WebAssembly SIMD128'}),
};
writeFileSync(join(dir,'wasm-build.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(target);
