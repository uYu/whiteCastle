// Evaluate an immutable day-training checkpoint on five paired openings.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {hash, openingFile, readJson, saveJson, seeds as monitorSeeds} from './jaipur-match-openings.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const {values: args} = parseArgs({options: {model:{type:'string'}, out:{type:'string'},
  suite:{type:'string'}, workers:{type:'string',default:'2'}, reference:{type:'string'},
  'prepare-only':{type:'boolean',default:false}}});
assert.ok(args.model && args.out && ['monitor','final'].includes(args.suite),
  'Pass --model CHECKPOINT/model.json --out EVAL_DIR --suite monitor|final [--workers 2] [--reference DIR]');
const workers = Number(args.workers);
assert.ok(Number.isInteger(workers) && workers >= 1 && workers <= 10);
const out = resolve(args.out), model = resolve(args.model);
const historicDir = join(root, 'outputs/jaipur-outcome-match-5s');
const reference = resolve(args.reference ?? historicDir);
assert.notEqual(out, historicDir);
assert.notEqual(out, reference);
const referenceProtocol = readJson(join(reference,'protocol.json'));
assert.equal(referenceProtocol.budgetMs,5000);
assert.deepEqual(referenceProtocol.seeds,monitorSeeds);
const seeds = args.suite === 'monitor' ? monitorSeeds : [2026112301,2026112302,2026112303,2026112304,2026112305];
const modelBytes = readFileSync(model);
const identity = {format:1, suite:args.suite, seeds, modelSha256:hash(modelBytes),
  defaultCoreSha256:hash(readFileSync(join(root,'src/game/wasm/white-castle.wasm')))};
assert.equal(identity.defaultCoreSha256,referenceProtocol.defaultCoreSha256);
const marker = join(out,'evaluation.json');
if (existsSync(marker)) {
  assert.deepEqual(readJson(marker),identity, 'Output is bound to another evaluation');
} else {
  for (const name of ['core.wasm','default.wasm','protocol.json','games','openings','replays','model.json']) {
    assert.ok(!existsSync(join(out,name)), 'Existing evaluation files in ' + out);
  }
  saveJson(marker,identity);
}

// Persist inputs before workers start. A retry must use exactly the same bytes.
function freeze(path, bytes) {
  if (existsSync(path)) {
    assert.equal(hash(readFileSync(path)),hash(bytes), 'Changed input in ' + path);
    return;
  }
  mkdirSync(dirname(path),{recursive:true});
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp,bytes);
  renameSync(temp,path);
}
const weights = join(out,'model.json');
freeze(weights,modelBytes);
if (args.suite === 'monitor') {
  for (const seed of seeds) {
    const bytes = readFileSync(openingFile(reference, seed));
    const opening = JSON.parse(bytes);
    assert.equal(opening.seed, seed);
    assert.equal(opening.stateHash, referenceProtocol.openings[seed]);
    assert.equal(opening.defaultCoreSha256, identity.defaultCoreSha256);
    freeze(openingFile(out,seed), bytes);
  }
}

function run(script, params) {
  execFileSync(process.execPath,['--experimental-strip-types',join(root,'scripts',script),...params],
    {cwd:root,stdio:'inherit'});
}
const wasm = join(out,'core.wasm'), build = join(out,'core-build.json');
if (!existsSync(wasm) || !existsSync(build)) run('build-jaipur-match.mjs',[wasm,weights]);
const meta = readJson(build);
assert.equal(meta.modelSha256,identity.modelSha256);
assert.equal(meta.productionWasmSha256,identity.defaultCoreSha256);
assert.equal(meta.wasmSha256,hash(readFileSync(wasm)));
const matchArgs = ['--out',out,'--model',weights,'--seeds',seeds.join(','),'--workers',String(workers)];
if (args['prepare-only']) matchArgs.push('--prepare-only');
run('run-jaipur-match.ts',matchArgs);
if (!args['prepare-only']) run('report-jaipur-match.mjs',[out]);
