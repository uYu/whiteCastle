import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, existsSync, realpathSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {withSearchBudgetControl,withSearchBudgetExport} from './search-budget-control.mjs';
import {applyValueSearchHooks, VALUE_HOOK_MODES} from './value-search-hooks.mjs';

const dir = resolve(process.argv[2]);
const mode = process.argv[3] ?? 'candidate';
const hookMode = mode === 'extract' ? 'candidate' : mode;
const boundaryRollout = mode === 'rollout-boundary';
const simd = process.argv.slice(4).includes('--simd');
assert.ok(mode === 'extract' || VALUE_HOOK_MODES.includes(mode), `Unknown value hook mode: ${mode}`);
assert.ok(!simd || mode !== 'extract', 'SIMD is an experimental inference build option');
assert.ok(!existsSync(join(dir, 'archive-validation.json')), 'Build in a fresh experiment directory');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let source = readFileSync(join(dir, 'baseline-source.cpp'), 'utf8');
const manifest = JSON.parse(readFileSync(join(dir, 'baseline-build.json'), 'utf8'));
assert.equal(hash(source), manifest.sourceSha256);
const begin = source.indexOf('double resourceValueAt(');
const end = source.indexOf('vector<Action> useful(', begin);
assert.ok(begin > 0 && end > begin);
const defaultEvaluator = source.slice(begin, end)
  .replace('double evaluate(', 'double defaultEvaluate(')
  .replace('double positionValue(', 'double defaultPositionValue(')
  .replace('return evaluate(s, index) - evaluate(s, 1 - index);',
    'return defaultEvaluate(s, index) - defaultEvaluate(s, 1 - index);')
  .replace('double value(', 'double defaultValue(')
  .replace('double v = positionValue(s, index);', 'double v = defaultPositionValue(s, index);');

const encoding = readFileSync(new URL('./value-neural-encoder.hpp', import.meta.url), 'utf8');
const featureVersion = Number(encoding.match(/LEARN_FEATURE_VERSION = (\d+)/)[1]);
const architecture = [4096, 16, 7];

let weights;
if (mode === 'extract') {
  weights = 'std::array<float,LEARN_O> neuralPrediction(const PublicFeatureEncoder &){return {};}';
} else {
  const model = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'));
  assert.equal(model.featureVersion, featureVersion, 'Re-extract features and train fresh weights for this encoder');
  assert.deepEqual(model.architecture, architecture);
  const vector = (values, length) => {
    assert.ok(Array.isArray(values) && values.length === length, 'Invalid model vector shape');
    return values.map(x => {
      assert.ok(Number.isFinite(x));
      return x.toExponential(8) + 'f';
    }).join(',');
  };
  const matrix = (rows, height, width) => {
    assert.ok(Array.isArray(rows) && rows.length === height, 'Invalid model matrix shape');
    return rows.map(row => '{' + vector(row, width) + '}').join(',');
  };
  const [inputs, hidden, outputs] = architecture;
  weights = `
static constexpr float NW1[LEARN_D][LEARN_H] = {${matrix(model.w1, inputs, hidden)}};
static constexpr float NB1[LEARN_H] = {${vector(model.b1, hidden)}};
static constexpr float NW2[LEARN_H][LEARN_O] = {${matrix(model.w2, hidden, outputs)}};
static constexpr float NB2[LEARN_O] = {${vector(model.b2, outputs)}};
std::array<float, LEARN_O> neuralPrediction(const PublicFeatureEncoder &enc) {
  auto h = std::to_array(NB1);
  for (unsigned group = 0; group < enc.touched.size(); ++group) {
    for (uint64_t bits = enc.touched[group]; bits; bits &= bits - 1) {
      const unsigned i = group * 64 + std::countr_zero(bits);
      const float x = enc.x[i];
      if (x != 0)
        for (int j = 0; j < LEARN_H; ++j) h[j] += x * NW1[i][j];
    }
  }
  for (float &v : h) v = std::max(0.f, v);
  auto out = std::to_array(NB2);
  for (int o = 0; o < LEARN_O; ++o) {
    for (int j = 0; j < LEARN_H; ++j) out[o] += h[j] * NW2[j][o];
    out[o] *= 50;
  }
  return out;
}
`;
}
const value = `
double predictionTotal(const std::array<float, LEARN_O> &prediction) {
  double result = 0;
  for (float v : prediction) result += v;
  return result;
}
double neuralPositionValue(const State &s, int index) {
  if (s.phase == Over) return total(s, index) - total(s, 1 - index);
  const PublicFeatureFacts facts(s);
  const auto own = neuralPrediction(PublicFeatureEncoder(s, index, facts));
  const auto other = neuralPrediction(PublicFeatureEncoder(s, 1 - index, facts));
  return predictionTotal(own) - predictionTotal(other);
}

`;
source = source.slice(0, begin) + defaultEvaluator + encoding + '\n' + weights + value + source.slice(end);
source = applyValueSearchHooks(source, hookMode);
function replace(search, replacement) {
  assert.equal(source.split(search).length, 2, `Unexpected neural source anchor: ${search}`);
  source = source.replace(search, replacement);
}

// Share existing rule queries with the encoder without repeating a die lookup
// for every destination or allocating a list when only its length is needed.
replace(`bool canPlace(const State &s, int color, int side, int space) {
  if (space < 0 || space > 10)
    return false;
  Die d = getDie(s, color, side);`,
`bool canPlace(const State &s, int color, const Die &d, int space) {
  if (space < 0 || space > 10)
    return false;`);
replace('int domainRow(int card, int color) {', `bool canPlace(const State &s, int color, int side, int space) {
  return canPlace(s, color, getDie(s, color, side), space);
}
int domainRow(int card, int color) {`);
replace('vector<int> visible(const State &s, int player, int color) {',
  'int visibleCount(const State &s, int player, int color) {');
replace(`  return vector<int>(domain[color].begin(),
                     domain[color].begin() + std::min(n + 1, 6));`,
`  return std::min(n + 1, 6);
}
vector<int> visible(const State &s, int player, int color) {
  return vector<int>(domain[color].begin(),
                     domain[color].begin() + visibleCount(s, player, color));`);

const dispatch = '  } else if (op == 2) {';
assert.ok(source.includes('op > 3') && source.includes(dispatch));
assert.ok(source.includes('  readGlobals();'));
source = source.replace('op > 3', 'op > 8')
  .replace('  readGlobals();', '  featureBoardReady = false;\n  readGlobals();')
  .replace(dispatch, `  } else if (op == 4) {
    put(LEARN_D); put(LEARN_FEATURE_VERSION);
    const PublicFeatureFacts facts(s);
    for (int p = 0; p < 2; ++p) {
      for (int v : facts.scores[p]) put(v);
      for (float x : PublicFeatureEncoder(s, p, facts).x) put(x);
    }
  } else if (op == 5) {
    const PublicFeatureFacts facts(s);
    for (int p = 0; p < 2; ++p) {
      const auto prediction = neuralPrediction(PublicFeatureEncoder(s, p, facts));
      for (float v : prediction) put(v);
      put(s.phase == Over ? total(s, p) : predictionTotal(prediction));
    }
` + dispatch);
const diagnosticsHeader = readFileSync(new URL('./value-search-diagnostics.hpp', import.meta.url), 'utf8');
replace('extern \"C\" {\nint abi_version()', diagnosticsHeader + '\nextern \"C\" {\nint abi_version()');
replace('  } else if (op == 4) {', '  } else if (op >= 6) {\n    runValueDiagnostic(s, op);\n  } else if (op == 4) {');

source = withSearchBudgetControl(source);
const name = mode === 'extract' ? 'extract' : 'after';
const sourcePath = join(dir, (mode === 'extract' ? 'extract' : 'candidate') + '-source.cpp');
const target = join(dir, name + '.wasm');
writeFileSync(sourcePath, source);
const exe = process.env.EMXX ?? 'em++';
const env = {...process.env, EM_CACHE: process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')};
const version = spawnSync(exe, ['--version'], {env, encoding: 'utf8'});
if (version.error) throw version.error;
assert.equal(version.status, 0, version.stderr);
const compiler = version.stdout.split('\n')[0];
// A 16-wide hidden layer packs into four f32x4 vectors across independent
// units. SIMD preserves the accumulation order within each hidden unit.
const budgetFlags = withSearchBudgetExport(manifest.flags);
const flags = simd ? [...budgetFlags, '-msimd128'] : budgetFlags;
const r = spawnSync(exe, [sourcePath, ...flags, '-o', target], {stdio: 'inherit', env});
if (r.error) throw r.error;
assert.equal(r.status, 0);
const build = {
  ...manifest, source: sourcePath, target, compiler, flags,
  sourceSha256: hash(source), wasmSha256: hash(readFileSync(target)),
  learnedOnly: hookMode === 'candidate', architecture, featureVersion,
  valueHooks: hookMode, mode, diagnosticVersion: 1,
  configurableActionBudget: true,
  ...(simd && {inferenceTarget: 'WebAssembly SIMD128'}),
  ...(boundaryRollout && {
    rolloutPolicy: 'Frozen default priority for simulated atomic steps; neural comparison of completed simulated chains',
  }),
  featureHashing: 'signed 64-bit rolling paths with a mixed bucket index',
};
writeFileSync(join(dir, mode === 'extract' ? 'extract-build.json' : 'wasm-build.json'), JSON.stringify(build, null, 2) + '\n');
console.log(target);
