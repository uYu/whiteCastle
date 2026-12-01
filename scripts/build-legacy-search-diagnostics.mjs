import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdirSync, realpathSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';

// An isolated instrumented copy of 1041. No loop bound, objective, candidate,
// cache, budget or op3 result field is changed. op12 alone enables the trace.
const dir = resolve(process.argv[2] ?? 'outputs/policy-search-gap-20261106/legacy-core');
const archive = resolve(process.argv[3] ?? 'audits/strategy-normal-37000-1041dad8f879');
assert.ok(!existsSync(join(dir, 'manifest.json')), 'Preserve existing diagnostic evidence; choose a fresh output directory');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const parent = JSON.parse(readFileSync(join(archive, 'wasm-build.json'), 'utf8'));
const original = readFileSync(join(archive, 'candidate-source.cpp'));
assert.equal(sha(original), parent.sourceSha256, 'Archived 1041 source hash mismatch');
assert.equal(sha(readFileSync(join(archive, 'after.wasm'))), parent.wasmSha256, 'Archived 1041 Wasm hash mismatch');
assert.equal(parent.wasmSha256, '1041dad8f879816afb93f1a3d95229d06a2629fc69df0db2e50aee7435913ba6');
let source = original.toString('utf8');
function replace(before, after) {
  assert.equal(source.split(before).length, 2, `Unexpected legacy diagnostic hook: ${before}`);
  source = source.replace(before, after);
}
const declarations = `
struct LegacyTraceCandidate {
  Action root;
  vector<Action> path;
  uint32_t salt = 0;
  double priority = 0, sum = 0;
  vector<double> outcomes;
  bool active = false, chosen = false;
};
struct LegacyTrace {
  int kind = 0, chosen = -1, generationNodes = 0, rolloutNodes = 0;
  int completedRollouts = 0, incompleteWorlds = 0;
  double spentBefore = 0, generationMs = 0, rolloutMs = 0;
  vector<LegacyTraceCandidate> candidates;
};
static bool legacyTraceEnabled = false, legacyTraceTimings = false;
static LegacyTrace legacyTrace;
`;
replace('static SearchDiagnostics diagnostics;', 'static SearchDiagnostics diagnostics;\n' + declarations);
replace('  diagnostics = {};\n  const auto actions = useful(s);',
  '  diagnostics = {};\n  if (legacyTraceEnabled) legacyTrace = {};\n  const auto actions = useful(s);');
replace('  if (s.phase == Turn) cached.diceStarted = true;',
  '  if (s.phase == Turn) cached.diceStarted = true;\n  if (legacyTraceEnabled) legacyTrace.spentBefore = cached.spent;');
replace('  if (sameMacro && key == cached.lastKey && cached.lastStep == s.steps)\n    return cached.lastAction;',
  '  if (sameMacro && key == cached.lastKey && cached.lastStep == s.steps) {\n    if (legacyTraceEnabled) legacyTrace.kind = 1;\n    return cached.lastAction;\n  }');
replace('    return deliver(cached.actions[cached.cursor++]);',
  '    {\n      if (legacyTraceEnabled) legacyTrace.kind = 2;\n      return deliver(cached.actions[cached.cursor++]);\n    }');
replace('  if (actions.size() == 1)\n    return deliver(actions[0]);',
  '  if (actions.size() == 1) {\n    if (legacyTraceEnabled) legacyTrace.kind = 3;\n    return deliver(actions[0]);\n  }');
replace('  if (difficulty == 0) {\n    vector<Node> ranked;',
  '  if (difficulty == 0) {\n    if (legacyTraceEnabled) legacyTrace.kind = 4;\n    vector<Node> ranked;');
replace('    diagnostics.reason = 4;\n    cached.spent',
  '    diagnostics.reason = 4;\n    if (legacyTraceEnabled) legacyTrace.kind = 5;\n    cached.spent');
replace('  SearchBudget budget{nodes, limit, begin + allowance};', `  SearchBudget budget{nodes, limit, begin + allowance};
  int legacyGenerationStartNodes = nodes;
  double legacyGenerationStart = legacyTraceEnabled && legacyTraceTimings ? wc_now() : 0;`);
replace('  diagnostics.candidates = int(trials.size());', `  diagnostics.candidates = int(trials.size());
  if (legacyTraceEnabled) {
    legacyTrace.kind = 6;
    legacyTrace.generationNodes = nodes - legacyGenerationStartNodes;
    if (legacyTraceTimings) legacyTrace.generationMs = wc_now() - legacyGenerationStart;
  }
  int legacyRolloutStartNodes = nodes;
  double legacyRolloutStart = legacyTraceEnabled && legacyTraceTimings ? wc_now() : 0;`);
replace('        batch.push_back(v);',
  '        batch.push_back(v);\n        if (legacyTraceEnabled) legacyTrace.completedRollouts++;');
replace('      if (!complete)\n        break;',
  '      if (!complete) {\n        if (legacyTraceEnabled) legacyTrace.incompleteWorlds++;\n        break;\n      }');
replace('  remember(s, trials[best].plan.path, trials[best].salt);', `  if (legacyTraceEnabled) {
    legacyTrace.rolloutNodes = nodes - legacyRolloutStartNodes;
    if (legacyTraceTimings) legacyTrace.rolloutMs = wc_now() - legacyRolloutStart;
  }
  remember(s, trials[best].plan.path, trials[best].salt);`);
replace('  if (cached.cursor < cached.actions.size())\n    cached.cursor++;\n  return deliver(trials[best].plan.root);', `  if (cached.cursor < cached.actions.size())
    cached.cursor++;
  // Capture only after the original budget accounting. Extra copies do not
  // reduce the searched allowance and contain no invented candidate/state.
  if (legacyTraceEnabled) {
    legacyTrace.chosen = int(best);
    for (size_t i = 0; i < trials.size(); i++) {
      const auto &t = trials[i];
      legacyTrace.candidates.push_back({t.plan.root, t.plan.path, t.salt,
          t.plan.v, t.sum, t.outcomes,
          std::find(active.begin(), active.end(), i) != active.end(), i == best});
    }
  }
  return deliver(trials[best].plan.root);`);
const serializer = `
void writeLegacySearchTrace(const State &s, const Action &a, int nodes, double elapsed) {
  put(1);
  writeAction(a);
  put(nodes); put(elapsed);
  put(diagnostics.candidates); put(diagnostics.worlds); put(diagnostics.active);
  put(diagnostics.reason); put(diagnostics.candidateWorlds); put(diagnostics.eliminated);
  put(diagnostics.replanning); put(diagnostics.remainingMs); put(diagnostics.allowanceMs);
  put(legacyTrace.kind); put(legacyTrace.chosen); put(legacyTraceTimings);
  put(legacyTrace.spentBefore); put(cached.spent);
  put(legacyTrace.generationMs); put(legacyTrace.rolloutMs);
  put(legacyTrace.generationNodes); put(legacyTrace.rolloutNodes);
  put(legacyTrace.completedRollouts); put(legacyTrace.incompleteWorlds);
  auto roots = useful(s);
  put(roots.size());
  for (const auto &root : roots) writeAction(root);
  put(legacyTrace.candidates.size());
  for (const auto &t : legacyTrace.candidates) {
    auto it = std::find(roots.begin(), roots.end(), t.root);
    put(it == roots.end() ? -1 : int(it - roots.begin()));
    put(t.salt); put(t.priority); put(t.sum); put(t.active); put(t.chosen);
    put(t.outcomes.size());
    for (double v : t.outcomes) put(v);
    put(t.path.size());
    for (const auto &step : t.path) writeAction(step);
  }
}
`;
replace('extern "C" {\nint abi_version()', serializer + '\nextern "C" {\nint abi_version()');
replace('op > 3 || difficulty < 0', '(op > 3 && op != 12) || difficulty < 0');
replace('  } else {\n    int nodes = 0;\n    double start = wc_now();', `  } else if (op == 12) {
    int timing = get();
    if (invalid || (timing != 0 && timing != 1)) return -3;
    legacyTraceEnabled = true;
    legacyTraceTimings = timing != 0;
    int nodes = 0;
    double start = wc_now();
    Action a = search(s, difficulty, nodes);
    double elapsed = wc_now() - start;
    writeLegacySearchTrace(s, a, nodes, elapsed);
    legacyTraceEnabled = false;
    legacyTraceTimings = false;
  } else {
    int nodes = 0;
    double start = wc_now();`);
mkdirSync(dir, {recursive: true});
writeFileSync(join(dir, 'original-source.cpp'), original);
const sourcePath = join(dir, 'legacy-search-diagnostics.cpp');
const target = join(dir, 'after.wasm');
writeFileSync(sourcePath, source);
const flags = [...parent.flags];
const compiler = process.env.EMXX ?? 'em++';
const env = {...process.env, EM_CACHE: process.env.EM_CACHE ?? join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')};
const version = spawnSync(compiler, ['--version'], {encoding: 'utf8', env});
if (version.error) throw version.error;
assert.equal(version.status, 0, version.stderr);
const result = spawnSync(compiler, [sourcePath, ...flags, '-o', target], {stdio: 'inherit', env});
if (result.error) throw result.error;
assert.equal(result.status, 0, 'Legacy diagnostic compilation failed');
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  schemaVersion: 1, operation: 12, diagnosticVersion: 1, source: sourcePath, target,
  sourceSha256: sha(source), wasmSha256: sha(readFileSync(target)),
  archivedSourceSha256: sha(original), archivedWasmSha256: parent.wasmSha256,
  archive, compiler: version.stdout.split('\n')[0], flags,
  unchanged: ['Original search loops', 'candidate generation', 'terminal objective', 'elimination', 'cached plans', 'whole-macro spent', 'op3 ABI'],
  trace: 'op12 only; same search and decision, then export complete candidate paths, original-world salts, heuristic priorities, committed margin vectors, active/chosen indices and legal-root coverage',
  timing: 'Optional instrumentation clock samples; disable timings for exact incrementing-clock op3/op12 oracle. Wall-clock diagnostics include unavoidable trace overhead.',
  budget: 'Original normal 5000 ms whole macro, 600 ms first-call reserve; linked replanning shares cached.spent. Original 48-world/8-million-node stopping caps retained.',
  productionCore: 'Unchanged; diagnostic operation is isolated in this output directory',
}, null, 2) + '\n');
console.log(target);
