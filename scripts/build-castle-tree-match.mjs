// Freeze one C++ source for both contestants. Only the test builds cap the
// advanced search at 5 seconds; the normal UI and training budgets are unchanged.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [destination, modelPath] = process.argv.slice(2);
assert(destination && modelPath, 'Usage: build-castle-tree-match.mjs OUTPUT MODEL_DIR');
const out = resolve(destination), model = resolve(modelPath);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const load = file => readFileSync(file, 'utf8');
const read = file => JSON.parse(load(file));
const write = (file, data) => writeFileSync(join(out, file), data);
const production = read('native/wasm-build.json');
const original = load(production.source);
assert.equal(hash(original), production.sourceSha256);
assert.equal(hash(readFileSync(production.target)), production.wasmSha256);
const metrics = read(join(model, 'metrics.json'));
assert.equal(metrics.sources[production.source], production.sourceSha256);
assert.equal(hash(readFileSync(join(model, 'model.cbm'))), metrics.modelSha256);
assert(metrics.cppMaxError <= 1e-6);
const manifest = load(join(model, 'manifest.json'));
assert.equal(hash(manifest), metrics.manifestSha256);
const used = new Set(JSON.parse(manifest).records.map(r => r.seed));
const seeds = Array.from({ length: 50 }, (_, i) => 6123401 + i);
assert(seeds.every(seed => !used.has(seed)), 'Match seeds overlap a model dataset');
assert(!existsSync(join(out,'protocol.json')) && !existsSync(join(out,'tree-build.json')),
  'A match or frozen build exists here. Resume with the match command or use a new directory.');
mkdirSync(out,{recursive:true});
const headers = {};
for (const name of ['castle-tree-linked.hpp', 'castle-tree-weights.hpp', 'castle-tree-features.hpp', 'castle-tree-value.hpp']) {
  const weights = name === 'castle-tree-weights.hpp';
  const data = load(join(weights ? model : 'scripts',name));
  headers[name] = hash(data);
  if (weights) assert.equal(headers[name], metrics.weightsSha256);
  else if (name !== 'castle-tree-linked.hpp') assert.equal(headers[name], metrics.sources['scripts/' + name]);
  write(name, data);
}
function replace(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, 'Missing or duplicate source anchor ' + anchor);
  return source.replace(anchor, () => replacement);
}
const before = replace(original, 'const double totalBudget = difficulty == 2 ? 8000 : 5000;',
  'const double totalBudget = 5000; // Advanced equal-time match only.');
let after = before;
const hook = (from,to) => { after = replace(after,from,to); };
hook('bool rolloutPolicy(State &s, SearchBudget &budget, int width, int planCount) {',
  '#include "castle-tree-linked.hpp"\nbool rolloutPolicy(State &s, SearchBudget &budget, int width, int planCount,\n                   castle_tree::LinkedEstimate *leaf = nullptr) {');
hook('    SearchBudget local{budget.nodes,\n                       std::min(budget.limit, budget.nodes + 2200),',
  '    if (leaf) leaf->observe(s);\n    SearchBudget local{budget.nodes,\n                       std::min(budget.limit, budget.nodes + 2200),');
hook('  if (!rolloutPolicy(n, budget, width, 2) || budget.exhausted()) return false;\n  sample.margin = terminalMargin(n, actor);',
  '  castle_tree::LinkedEstimate leaf{actor};\n  if (!rolloutPolicy(n, budget, width, 2, &leaf) || budget.exhausted()) return false;\n  sample.margin = leaf.backedUp(terminalMargin(n, actor));');
hook('  diagnostics = {};','  diagnostics = {};\n  castle_tree::evaluations = 0;');
hook('    put(diagnostics.cacheHit);','    put(diagnostics.cacheHit);\n    put(0x54524531); // TRE1\n    put(castle_tree::evaluations);');
const env = {...process.env, EM_CACHE:process.env.EM_CACHE || join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')};
const compiler = process.env.EMXX || 'em++';
const version = execFileSync(compiler, ['--version'], {env,encoding:'utf8'}).split('\n')[0];
write('production.cpp',original);
write('production.wasm',readFileSync(production.target));
const builds = {};
for (const [id,source] of Object.entries({before,after})) {
  write(id + '.cpp',source);
  execFileSync(compiler,[id + '.cpp',...production.flags,'-o',id + '.wasm'],{cwd:out,env,stdio:'inherit'});
  builds[id] = {sourceSha256:hash(source), wasmSha256:hash(readFileSync(join(out,id+'.wasm')))};
}
const build = {production, builds, headers, seeds, compiler:version, modelSha256:metrics.modelSha256,
  trees:metrics.trees, features:metrics.features, modelWeight:0.5, difficulty:'hard', completeDieBudgetMs:5000};
write('tree-build.json', JSON.stringify(build,null,2)+'\n');
console.log('Frozen tree-value duel',out,builds);
