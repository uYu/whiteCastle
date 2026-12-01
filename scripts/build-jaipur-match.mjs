import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = resolve(process.argv[2] ?? join(root, 'outputs/jaipur-outcome-match-5s/core.wasm'));
const weightPath = resolve(process.argv[3] ?? join(root, 'outputs/jaipur-outcome-v2/model.json'));
const read = name => readFileSync(join(root, name), 'utf8');
const sha = data => createHash('sha256').update(data).digest('hex');
const modelBytes = readFileSync(weightPath), model = JSON.parse(modelBytes);
assert.equal(model.kind, 'white-castle-outcome-q-v2');
assert.equal(model.output, 'tanh');
assert.equal(model.boardWeights.length, 4096);
assert.notEqual(target, join(root, 'src/game/wasm/white-castle.wasm'));
const width = model.bias.length;
function row(values) {
  assert.equal(values.length, width);
  assert.ok(values.every(Number.isFinite));
  return '{' + values.join(',') + '}';
}

// Map each exported token to the exact Python vocabulary row. Zero denotes
// an unknown token and indexes a permanent all-zero vector.
const tokens = Object.keys(model.actionWeights);
const ids = new Map(tokens.map((key, i) => [key, i + 1]));
const id = token => ids.get(token) ?? 0;
const moves = new Set();
for (const token of tokens) {
  const match = /^(?:move|at\/[0-7])\/([0-9]+(?:,[0-9]+){4})$/.exec(token);
  if (match) moves.add(match[1]);
  else assert.match(token, /^(?:type\/(?:[0-9]|1[0-4])|length\/[0-8])$/);
}
const cases = [...moves].map(move => {
  const fields = move.split(',').map(Number);
  assert.ok(fields.every(n => n >= 0 && n < 256));
  const key = fields.reduce((n, x) => n * 256n + BigInt(x), 0n);
  const position = Array.from({length: 8}, (_, j) => id('at/' + j + '/' + move));
  return 'case ' + key + 'ull: return {' + id('move/' + move) + ',{' + position.join(',') + '}};';
});
const weights = [
  'using MatchVector = std::array<double,' + width + '>;',
  'static constexpr MatchVector matchBias=' + row(model.bias) + ', matchHead=' + row(model.head) + ';',
  'static constexpr double matchIntercept=' + model.intercept + ';',
  'static constexpr MatchVector matchBoardWeights[]={' + model.boardWeights.map(row).join(',\n') + '};',
  'static constexpr MatchVector matchTokens[]={{},' + tokens.map(token => row(model.actionWeights[token])).join(',\n') + '};',
  'static constexpr int matchTypes[]={' + Array.from({length:15}, (_,i) => id('type/' + i)).join(',') + '};',
  'static constexpr int matchLengths[]={' + Array.from({length:9}, (_,i) => id('length/' + i)).join(',') + '};',
  'struct MatchActionIds {int move; std::array<int,8> positions;};',
  'MatchActionIds matchActionIds(uint64_t key) {switch(key){' + cases.join('\n') + 'default: return {};}}',
].join('\n');
assert.ok(Number.isFinite(model.intercept));
const sourcePath = 'native/white_castle.cpp', original = read(sourcePath);
const manifest = JSON.parse(read('native/wasm-build.json'));
assert.equal(sha(original), manifest.sourceSha256);
const encoderPath = 'scripts/value-neural-encoder.hpp';
function replace(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Changed C++ entry point: ' + before);
  return source.replace(before, () => after);
}
let encoder = replace(read(encoderPath), 'visibleCount(s, p, c)', 'int(visible(s, p, c).size())');
encoder = replace(encoder, 'canPlace(s, c, die, place)', 'canPlace(s, c, side, place)');
const headers = ['scripts/douzero-core.hpp', 'scripts/jaipur-q-candidates.hpp', 'scripts/jaipur-match.hpp'];
const entry = 'extern "C" {\nint abi_version()';
let source = replace(original, entry, [encoder, weights, ...headers.map(read), entry].join('\n'));
source = replace(source, 'op > 4 ||', '(op > 4 && op != 19 && op != 51 && op != 52) ||');
source = replace(source, '  readGlobals();', '  featureBoardReady=false;\n  readGlobals();');
source = replace(source, '  if (op == 0) {', '  if (op == 19) { put(jaipurTerminalWinner(s));\n  } else if (op == 51) { matchDecision(s);\n  } else if (op == 52) { matchFixedPath(s);\n  } else if (op == 0) {');
mkdirSync(dirname(target), {recursive:true});
const scratch = mkdtempSync(join(dirname(target), '.jaipur-match-build-'));
try {
  const cpp = join(scratch, 'match.cpp'), wasm = join(scratch, 'match.wasm');
  writeFileSync(cpp, source);
  const result = spawnSync(process.env.EMXX ?? 'em++', [cpp, ...manifest.flags, '-o', wasm], {
    env: {...process.env, EM_CACHE:process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')},
    stdio:'inherit',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
  const meta = {
    modelSha256: sha(modelBytes), productionSourceSha256: sha(original), productionWasmSha256: manifest.wasmSha256,
    sourceSha256: sha(source), wasmSha256: sha(readFileSync(wasm)),
    inputSources: Object.fromEntries([encoderPath, ...headers].map(p => [p, sha(read(p))])),
    output: target, model: weightPath, compilerFlags: manifest.flags,
    decisionOp: 51, fixedPathOp: 52, terminalWinnerOp: 19, format: 1,
  };
  renameSync(wasm, target);
  writeFileSync(join(dirname(target), 'core-build.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(JSON.stringify(meta));
} finally {
  rmSync(scratch, {recursive:true, force:true});
}
