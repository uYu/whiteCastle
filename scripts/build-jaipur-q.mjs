import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const target = resolve(process.argv[2] ?? join(repo, 'outputs/jaipur-outcome-v2/core.wasm'));
const production = join(repo, 'src/game/wasm/white-castle.wasm');
assert.notEqual(target, production, 'Choose an experimental target');
const flags = JSON.parse(readFileSync(join(repo, 'native/wasm-build.json'), 'utf8')).flags;
let source = readFileSync(join(repo, 'native/white_castle.cpp'), 'utf8');
function replaceOnce(original, needle, value) {
  assert.equal(original.split(needle).length, 2, 'Unrecognized source: ' + needle);
  return original.replace(needle, () => value);
}
// The archived v3 encoder uses two optimized overloads of production queries.
// The current rule core exposes the same results through its normal accessors.
let encoder = readFileSync(join(repo, 'scripts/value-neural-encoder.hpp'), 'utf8');
encoder = replaceOnce(encoder, 'visibleCount(s, p, c)', 'int(visible(s, p, c).size())');
encoder = replaceOnce(encoder, 'canPlace(s, c, die, place)', 'canPlace(s, c, side, place)');
const helpers = ['douzero-core.hpp', 'jaipur-q-candidates.hpp']
  .map(name => '#include ' + JSON.stringify(join(repo, 'scripts', name))).join('\n');
const entry = 'extern "C" {\nint abi_version()';
source = replaceOnce(source, entry, encoder + '\n' + helpers + '\n' + entry);
source = replaceOnce(source, 'op > 4 ||', '(op > 4 && op != 16 && op != 19 && op != 20) ||');
source = replaceOnce(source, '  readGlobals();', '  featureBoardReady = false;\n  readGlobals();');
source = replaceOnce(source, '  if (op == 0) {', '  if (op == 16) { jaipurQFeatures(s);\n  } else if (op == 19) { put(jaipurTerminalWinner(s));\n  } else if (op == 20) { jaipurQPlans(s);\n  } else if (op == 0) {');

mkdirSync(dirname(target), {recursive:true});
const scratch = mkdtempSync(join(dirname(target), '.jaipur-q-build-'));
try {
  const cpp = join(scratch, 'core.cpp'), wasm = join(scratch, 'core.wasm');
  writeFileSync(cpp, source);
  const result = spawnSync(process.env.EMXX ?? 'em++', [cpp, ...flags, '-o', wasm], {
    env: {...process.env, EM_CACHE:process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')},
    stdio:'inherit',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Diagnostic C++ compilation failed');
  renameSync(wasm, target);
  console.log(target);
} finally {
  rmSync(scratch, {recursive:true, force:true});
}
