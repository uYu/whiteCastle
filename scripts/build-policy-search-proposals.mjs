import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, realpathSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';

// This experiment is built from an archived actor, not from the mutable default
// search source. No production/op9 implementation or frozen weights are edited.
assert.equal(process.argv.length, 4,
  'Usage: node scripts/build-policy-search-proposals.mjs OUTPUT_DIR FROZEN_CHECKPOINT_DIR');
const dir = resolve(process.argv[2]);
const checkpoint = resolve(process.argv[3]);
assert.notEqual(dir, checkpoint, 'Build the experiment outside the frozen checkpoint');
assert.ok(!existsSync(join(dir, 'archive-validation.json')), 'Do not replace an archived training core');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const parent = JSON.parse(readFileSync(join(checkpoint, 'wasm-build.json'), 'utf8'));
const sourceBytes = readFileSync(join(checkpoint, 'policy-source.cpp'));
const modelBytes = readFileSync(join(checkpoint, 'policy-model.json'));
assert.equal(sha(sourceBytes), parent.sourceSha256, 'Frozen policy source does not match its manifest');
assert.equal(sha(modelBytes), parent.policyModelSha256, 'Frozen policy weights do not match their manifest');
assert.equal(sha(readFileSync(join(checkpoint, 'after.wasm'))), parent.wasmSha256,
  'Frozen policy Wasm does not match its manifest');
const model = JSON.parse(modelBytes);
assert.equal(model.policyVersion, 2, 'Paired experiment requires the archived v2 actor');
assert.equal(model.head, 'bilinear-tanh');
assert.deepEqual(model.architecture, [4096, 512, 16, 1]);
assert.equal(parent.candidatePolicy, 'prefix-v1', 'Use the original shared public prefix pool');
assert.equal(parent.probabilityPolicy, 'flat-v1');

let source = sourceBytes.toString('utf8');
const header = readFileSync(new URL('./policy-search-proposals.hpp', import.meta.url), 'utf8');
const legacyDir=resolve('audits/strategy-normal-37000-1041dad8f879');
const legacyManifest=JSON.parse(readFileSync(join(legacyDir,'wasm-build.json'),'utf8'));
const legacyBytes=readFileSync(join(legacyDir,'candidate-source.cpp'));
assert.equal(sha(legacyBytes),legacyManifest.sourceSha256);
assert.equal(sha(readFileSync(join(legacyDir,'after.wasm'))),legacyManifest.wasmSha256);
const legacySource=legacyBytes.toString('utf8');
const plannerStart=legacySource.indexOf('vector<Node> planTurn(');
const plannerEnd=legacySource.indexOf('// Semantic public-state',plannerStart);
assert.ok(plannerStart>0&&plannerEnd>plannerStart);
const legacyPlanner=legacySource.slice(plannerStart,plannerEnd).replace('vector<Node> planTurn(', 'vector<Node> legacyProposalPlanTurn(');

function replace(before, after) {
  assert.equal(source.split(before).length, 2, `Unexpected paired search hook: ${before}`);
  source = source.replace(before, after);
}
replace('extern "C" {\nint abi_version()', legacyPlanner + '\n' + header + '\nextern "C" {\nint abi_version()');
// op10 belongs to the previous isolated PUCT experiment, and is deliberately
// rejected here. op0..4 and the archived direct policy op9 remain identical.
replace('op > 9', 'op > 11 || op == 10');
replace('  } else if (op == 9) {', '  } else if (op == 11) {\n    runPolicySearchPaired(s);\n  } else if (op == 9) {');

mkdirSync(dir, {recursive: true});
const sourcePath = join(dir, 'policy-search-proposals.cpp');
const target = join(dir, 'after.wasm');
writeFileSync(sourcePath, source);
const flags = parent.flags.map(flag => {
  const prefix = '-sEXPORTED_FUNCTIONS=';
  if (!flag.startsWith(prefix)) return flag;
  const names = JSON.parse(flag.slice(prefix.length));
  if (!names.includes('_reset_policy_search_paired')) names.push('_reset_policy_search_paired');
  return prefix + JSON.stringify(names);
});
const compiler = process.env.EMXX ?? 'em++';
const env = {...process.env,
  EM_CACHE: process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')};
const version = spawnSync(compiler, ['--version'], {encoding: 'utf8', env});
if (version.error) throw version.error;
assert.equal(version.status, 0, version.stderr);
const result = spawnSync(compiler, [sourcePath, ...flags, '-o', target], {stdio: 'inherit', env});
if (result.error) throw result.error;
assert.equal(result.status, 0, 'Paired experimental Wasm compilation failed');
const manifest = {
  schemaVersion: 1, abi: 1, operation: 11, diagnosticVersion: 2,
  source: sourcePath, target, sourceSha256: sha(source), wasmSha256: sha(readFileSync(target)),
  parentCheckpoint: checkpoint, parentPolicySourceSha256: parent.sourceSha256,
  parentPolicyWasmSha256: parent.wasmSha256, policyModelSha256: parent.policyModelSha256,
  policySearchProposalHeaderSha256: sha(header), legacySourceSha256:sha(legacyBytes), legacyPlannerSha256:sha(legacyPlanner),
  compiler: version.stdout.split('\n')[0], flags,
  architecture: model.architecture, policyVersion: 2, featureVersion: parent.featureVersion,
  head: model.head, scoreScale: model.scoreScale, weights: 'Frozen; no training or value network',
  candidatePolicy: 'public-proposal-union-v1', parentCandidatePolicy:parent.candidatePolicy,
  algorithm: 'Common-world paired terminal-margin comparison with complete-world commits and elimination',
  pool: 'Same union of original public pool and archived complete-plan public prefixes; both arms infer every prefix; no post-reveal move is included',
  coverage: 'Every legal root retains exactly one chain; mode0 original safety, mode1 first legacy proposal if available, otherwise the original safety',
  onlyArmDifference: 'One selected chain per legal root: original public safety (mode 0), or first legacy full-plan public proposal where available (mode 1). Both build and infer the identical union pool.',
  proposalGeneration:'Exact archived 1041 planTurn; three independent hidden samples, width128/count16, 20000 generation nodes per world, original interleaved 24 complete plans; truncate at first reveal; all work charged to shared deadline',
  evaluation: 'Actual actor-view C++ terminal score margin; identical objective for allocation, elimination and final choice',
  commonWorlds: 'Candidates share hidden-world seed and rollout random stream; interrupted worlds do not enter statistics',
  fullActionTimeBudget: 'One shared macro allowance including generation, inference and linked replanning; first call reserves 600 ms at 5 s, proportionally less for short budgets',
  exemptions: 'Cached public prefix, a unique legal action, or all candidates with exact terminal scores can finish immediately',
  productionCore: 'Unchanged; op11 is available only in this isolated experimental core',
};
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(target);
