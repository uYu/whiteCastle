import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
assert.ok(process.argv[2], 'Provide the training output path for baseline-2s.wasm');
const target = resolve(process.argv[2]);
const manifest = JSON.parse(readFileSync(join(root, 'native/wasm-build.json'), 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const production = readFileSync(join(root, manifest.source), 'utf8');
assert.notEqual(target, join(root, manifest.target));
assert.equal(sha(production), manifest.sourceSha256);
const clock = 'const double totalBudget = difficulty == 2 ? 8000 : 5000;';
assert.equal(production.split(clock).length, 2, 'Check the production dice clock');
const training = production.replace(clock, 'const double totalBudget = difficulty == 2 ? 8000 : 2000;');
mkdirSync(dirname(target), {recursive: true});
const scratch = mkdtempSync(join(dirname(target), '.compile-baseline-'));
try {
  const source = join(scratch, 'training.cpp'), wasm = join(scratch, 'training.wasm');
  writeFileSync(source, training);
  const result = spawnSync(process.env.EMXX ?? 'em++', [source, ...manifest.flags, '-o', wasm], {
    env: {...process.env, EM_CACHE: process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')},
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0);
  const meta = {format: 1, budgetMs: 2000, productionSourceSha256: manifest.sourceSha256,
    productionWasmSha256: manifest.wasmSha256, sourceSha256: sha(training), wasmSha256: sha(readFileSync(wasm))};
  const metaPath = join(scratch, 'baseline.json');
  writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
  renameSync(wasm, target);
  renameSync(metaPath, target + '.json');
  console.log(JSON.stringify(meta));
} finally {
  rmSync(scratch, {recursive: true, force: true});
}
