import assert from 'node:assert/strict';
import {readFileSync as read,writeFileSync as write,mkdirSync,realpathSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const out=resolve(process.argv[2]??'outputs/main-action-search-trace-20261116');mkdirSync(out,{recursive:true});
assert.ok(!existsSync(join(out,'build.json')),'Preserve completed search evidence; use a fresh build directory');
const parent=read('native/white_castle.cpp','utf8'),manifest=JSON.parse(read('native/wasm-build.json'));
const sha=x=>createHash('sha256').update(x).digest('hex');assert.equal(sha(parent),manifest.sourceSha256);
assert.equal(sha(parent),'ce3d5f75999c80e824f115b3e9421fc8a2b48de2cfde42d5d9bc44ad1c713310');
let source=parent;
function replace(a,b){assert.equal(source.split(a).length,2,`Hook not unique: ${a}`);source=source.replace(a,b);}
replace('vector<Node> planTurn(const State &start, int width, int count,',`static bool mainTraceEnabled = false, mainTraceGeneration = false;
static uint32_t mainTraceSalt = 0;
void traceGenerationBegin(const State &);
void traceGenerationDepth(int, const vector<Node> &, const vector<Node> &);
void traceGenerationFinished(const vector<Node> &);
void traceGenerationReturned(const vector<Node> &);
vector<Node> planTurn(const State &start, int width, int count,`);
replace('  static SearchKeySet seen;\n  int index = start.actor;','  static SearchKeySet seen;\n  traceGenerationBegin(start);\n  int index = start.actor;');
replace('    beam = std::move(kept);','    traceGenerationDepth(depth, children, kept);\n    beam = std::move(kept);');
replace('  rankNodes(finished);\n  vector<Node> result;','  rankNodes(finished);\n  traceGenerationFinished(finished);\n  vector<Node> result;');
replace('  return result;\n}\n// Semantic public-state','  traceGenerationReturned(result);\n  return result;\n}\n// Semantic public-state');
replace('size_t preferMainActionTrial(const vector<Trial> &trials,',read('scripts/main-action-search-trace.hpp','utf8')+'\nsize_t preferMainActionTrial(const vector<Trial> &trials,');
replace('  diagnostics = {};\n  const auto actions = useful(s);','  diagnostics = {};\n  if (mainTraceEnabled) mainTrace = {};\n  const auto actions = useful(s);');
replace('    diagnostics.cacheHit = 1;\n    return cached.lastAction;','    diagnostics.cacheHit = 1;\n    if (mainTraceEnabled) mainTrace.kind = 1;\n    return cached.lastAction;');
replace('    return deliver(cached.actions[cached.cursor++]);','    if (mainTraceEnabled) mainTrace.kind = 2;\n    return deliver(cached.actions[cached.cursor++]);');
replace('  if (actions.size() == 1)\n    return deliver(actions[0]);','  if (actions.size() == 1) {\n    if (mainTraceEnabled) mainTrace.kind = 3;\n    return deliver(actions[0]);\n  }');
replace('    diagnostics.reason = 4;','    diagnostics.reason = 4;\n    if (mainTraceEnabled) mainTrace.kind = 4;');
replace('    generated.push_back(planTurn(sampleHidden(s, salt),','    mainTraceGeneration = mainTraceEnabled; mainTraceSalt = salt;\n    generated.push_back(planTurn(sampleHidden(s, salt),');
replace('    salts.push_back(salt);','    mainTraceGeneration = false;\n    salts.push_back(salt);');
replace('  diagnostics.candidates = int(trials.size());','  if (mainTraceEnabled) mainTrace.eliminated.resize(trials.size());\n  diagnostics.candidates = int(trials.size());');
replace('          else diagnostics.eliminated++;',`          else {
            if (mainTraceEnabled) mainTrace.eliminated[i] = {world+1, trials[best].rank(), trials[best].rank()-trials[i].rank()};
            diagnostics.eliminated++;
          }`);
replace('  if (diceSearch && cached.mainStartKnown && diagnostics.worlds > 0 &&',`  if (mainTraceEnabled) {
    mainTrace.numericBest = int(best); mainTrace.diceSearch = diceSearch;
    mainTrace.exactTerminal = exactTerminalComparison;
  }
  if (diceSearch && cached.mainStartKnown && diagnostics.worlds > 0 &&`);
replace('    best = preferMainActionTrial(trials, active, best);','    if (mainTraceEnabled) mainTrace.entered = true;\n    best = preferMainActionTrial(trials, active, best);');
replace('  if (cached.cursor < cached.actions.size())\n    cached.cursor++;',`  finishMainTrace(s, trials, active, best);
  if (cached.cursor < cached.actions.size())
    cached.cursor++;`);
replace('op > 4 || difficulty','op > 5 || difficulty');
replace('    int nodes = 0;\n    double start = wc_now();','    mainTraceEnabled = op == 5;\n    int nodes = 0;\n    double start = wc_now();');
replace('    put(diagnostics.cacheHit);','    put(diagnostics.cacheHit);\n    if (mainTraceEnabled) writeMainSearchTrace();\n    mainTraceEnabled = false;');
write(join(out,'core.cpp'),source);
const r=spawnSync(process.env.EMXX??'em++',[join(out,'core.cpp'),...manifest.flags,'-o',join(out,'core.wasm')],{stdio:'inherit',env:{...process.env,EM_CACHE:join(realpathSync(tmpdir()),'whitecastle-emscripten-cache')}});
if(r.error)throw r.error;assert.equal(r.status,0);
write(join(out,'build.json'),JSON.stringify({parentSha256:sha(parent),parentWasmSha256:manifest.wasmSha256,sourceSha256:sha(source),wasmSha256:sha(read(join(out,'core.wasm'))),flags:manifest.flags,mode:'op5 opt-in trace; op3 original ABI; no time control, heuristic, candidate selection, rollout, elimination or preference changes'},null,2));
console.log(out);
