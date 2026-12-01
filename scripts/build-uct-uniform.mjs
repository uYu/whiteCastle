import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {applySearchRewardFilter} from './search-reward-filter.mjs';
const dir = resolve(process.argv[2] ?? 'outputs/uct-uniform-20261107/core');
assert.ok(!existsSync(join(dir, 'manifest.json')), 'Choose a fresh experiment directory');
const sha = data => createHash('sha256').update(data).digest('hex');
const parent = readFileSync('native/white_castle.cpp', 'utf8');
const build = JSON.parse(readFileSync('native/wasm-build.json', 'utf8'));
assert.equal(sha(parent), build.sourceSha256);
assert.equal(sha(readFileSync('src/game/wasm/white-castle.wasm')), build.wasmSha256);
const slice = (start, end) => {
  const a = parent.indexOf(start), b = parent.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start); return parent.slice(a, b);
};
const header = readFileSync(new URL('./uct-uniform.hpp', import.meta.url), 'utf8');
// Copy rules/storage/scoring and semantic public hashing only. Heuristic
// evaluation, beam generation, old rollout and old search are physically absent.
let source = parent.slice(0, parent.indexOf('double resourceValueAt(')) +
  slice('uint64_t mix(', 'uint64_t positionHash(') +
  slice('State sampleHidden(', 'bool turnDone(') +
  slice('// Semantic public-state', 'struct CachedPlan {') + 'void writeAction(const Action &a);\n' + header + '\n' +
  parent.slice(parent.indexOf('int count(int limit = 2048)'));
source = applySearchRewardFilter(source, parent);
// Full card semantics, including lanterns, determine canonical hidden order.
source = source.replace('  uint64_t h = mix(1469598103934665603ull, cards[id].tier);',
  '  uint64_t h = mix(1469598103934665603ull, cards[id].tier);\n  h = (h ^ effectHash(effects[cards[id].lantern])) * 1099511628211ull;');
source = source.replace('  auto random = [&]() {', '  if (!rng) rng = 1;\n  auto random = [&]() {');
const old = source.slice(source.indexOf('  } else {\n    int nodes = 0;\n    double start = wc_now();', source.indexOf('int run(')), source.indexOf('  return invalid ? -5 : wi;', source.indexOf('int run(')));
assert.ok(old.includes('Action a = search('));
source = source.replace(old, `  } else {
    int totalBudget = get();
    if (invalid || totalBudget < 0 || totalBudget > 10000 || ri != ilen) return -3;
    int nodes = 0;
    double start = wc_now();
    Action action = uniformSearch(s, totalBudget, nodes);
    writeUniformTrace(action, nodes, wc_now() - start);
  }
`);
const opGuard = 'op > 4 || difficulty';
assert.equal(source.split(opGuard).length, 2);
source = source.replace(opGuard, '(op > 2 && op != 4 && op != 13) || difficulty');
for (const name of ['resourceValueAt(', 'effectValue(', 'planTurn(', 'positionValue(', 'rankNodes(', 'convincinglyWorse('])
  assert.ok(!source.includes(name), `Heuristic dependency survived: ${name}`);
mkdirSync(dir, {recursive:true});
const path = join(dir, 'uct-uniform.cpp'), target = join(dir, 'after.wasm');
writeFileSync(path, source);
const compiler = process.env.EMXX ?? 'em++';
const env = {...process.env, EM_CACHE: process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')};
const version = spawnSync(compiler, ['--version'], {env, encoding:'utf8'});
const result = spawnSync(compiler, [path, ...build.flags, '-o', target], {env, stdio:'inherit'});
if(result.error) throw result.error;
assert.equal(result.status, 0);
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({schemaVersion:1, operation:13, diagnosticVersion:2,
  sourceSha256:sha(source), wasmSha256:sha(readFileSync(target)), headerSha256:sha(header),
  parentSourceSha256:sha(parent), productionWasmSha256:build.wasmSha256, compiler:version.stdout.split('\n')[0], flags:build.flags,
  algorithm:'Atomic-action UCT; sampled chance observations; uniform terminal rollouts over reward-safe search actions',
  rewardFilter:'Shared production C++ searchActions; rule legal() unchanged; dominated free skips and full resource choices removed',
  objective:'Raw terminal score difference; ties return zero', exploration:20,
  finalChoice:'Most visited edge, mean-margin tie break; exact minimax if entire chance-free subtree solved',
  budget:'5000 ms per complete dice action; 600 ms first-call reserve, min(100 ms,10%) on replans; no node or iteration quota',
  hiddenInformation:'Canonical remaining card multisets with fresh sampled order/RNG each iteration; tree keyed by semantic public observations; no claim of full general-purpose ISMCTS',
  dependencies:'Rules/score/storage copied from verified production source; heuristic evaluators and beam search physically removed',
  production:'Unchanged; experiment only'}, null, 2)+'\n');
console.log(target);
