import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'outputs/mcts-reuse-ab-20261121');
assert(!existsSync(join(out, 'protocol.json')), 'Use a new output directory after declaring a match');
mkdirSync(out, { recursive:true });
const read = (path) => readFileSync(path, 'utf8');
const sha = (data) => createHash('sha256').update(data).digest('hex');
function replaceOnce(source, old, updated) {
  assert.equal(source.split(old).length, 2, old);
  return source.replace(old, () => updated);
}
const parents = {
  opening: 'outputs/opening-select-value-20261118',
  macro: 'outputs/mcts-optimized-vs-yesterday-20261113-10s/match',
};
const rulesSource = read('native/white_castle.cpp');
function block(source, startMark, endMark) {
  const start=source.indexOf(startMark), end=source.indexOf(endMark,start);
  assert(start>=0 && end>start, startMark);
  return source.slice(start,end);
}
const rulesPrefix=rulesSource.slice(0,rulesSource.indexOf('double resourceValueAt('));
const codec=block(rulesSource,'int count(int limit','int run(int op');
const env = {...process.env, EM_CACHE:join(realpathSync(tmpdir()), 'whitecastle-emscripten-cache')};
const builds = {};
for (const [stage, directory] of Object.entries(parents)) {
  const manifest = JSON.parse(read(join(directory, stage === 'opening' ? 'build.json' : 'protocol.json')));
  const parent = manifest.builds.find(b => b.name === 'new');
  const frozen = read(join(directory, 'cores/new.cpp'));
  assert.equal(sha(frozen), parent.sourceSha256);
  for (const side of ['before','after']) {
    let cpp = frozen;
    if (stage === 'opening') {
      assert(cpp.startsWith(rulesPrefix) && cpp.includes(codec));
      const tag = '// Link-first v2:';
      const start = cpp.indexOf(tag), end = cpp.indexOf('int count(int limit = 2048)', start);
      assert(start >= 0 && end > start);
      if (side === 'after') {
        const header = read('scripts/opening-link-search.hpp');
        assert(header.startsWith(tag) && header.includes('openingRoot(source,budget,rootContext,key)'));
        cpp = cpp.slice(0,start) + header + '\n' + cpp.slice(end);
      }
      const originalBudget = side === 'before' ? '10000' : 'difficulty==2?8000:5000';
      cpp = replaceOnce(cpp, 'const double budgetTotal=' + originalBudget + ',remaining=', 'const double budgetTotal=5000,remaining=');
      // Capture the root's candidate count before promotion. Reading these fields does
      // not change expansion, ordering or accounting. The marker extends benchmark op6 only.
      cpp = replaceOnce(cpp, 'static OpeningTrace openingTrace;', 'static OpeningTrace openingTrace;\nstatic int previousRootEdges,previousRootCertificates,incompleteRoot;');
      const budget = 'SearchBudget budget{nodes,1000000000,begin+openingTrace.allowance};';
      const incomplete = side === 'after' ? '!n.proposalsReady||!n.certificatesReady' : '-1';
      cpp = replaceOnce(cpp, budget, budget + '\n  {auto previous=openingTree.observed.find(key);if(previous!=openingTree.observed.end()){const auto &n=openingTree.nodes[previous->second];previousRootEdges=int(n.edges.size());previousRootCertificates=n.certificates;incompleteRoot=' + incomplete + ';}}');
      cpp = replaceOnce(cpp, '} else if(op==6) {', '} else if(op==6) {\n    previousRootEdges=previousRootCertificates=incompleteRoot=-1;');
      cpp = replaceOnce(cpp, 'writeOpeningTrace();', 'writeOpeningTrace();put(6021);put(previousRootEdges);put(previousRootCertificates);put(incompleteRoot);');
    } else {
      // This search predates deferred castle room refills. Use the same rule and
      // codec code for both search families, including the C++ legality checks.
      cpp = '#include <memory>\n' + rulesPrefix +
        'void advanceInPlace(State &s,const Action &a){s=advance(std::move(s),a);}\n' +
        cpp.slice(cpp.indexOf('bool rewardHasRoom('));
      cpp = replaceOnce(cpp,block(cpp,'int count(int limit','int run(int op'),codec);
    }
    if (stage === 'macro' && side === 'after') {
      const header = read('scripts/macro-mcts.hpp');
      const rootPlans = '  uniformTree.rootPlans(root,source,deadline,transitions);';
      const guard = '  const auto &rootNode=uniformTree.nodes[root];\n  if(rootNode.visits>rootNode.leafVisits) {';
      assert(header.includes('\n'+rootPlans+'\n') && header.includes(guard));
      cpp = replaceOnce(cpp, '  if(!uniformTree.nodes[root].visits)uniformTree.rootPlans(root,source,deadline,transitions);', rootPlans);
      cpp = replaceOnce(cpp, '  if(uniformTree.nodes[root].visits) {', guard);
    }
    const stem = stage + '-' + side;
    const source = join(out, stem + '.cpp'), wasm = join(out, stem + '.wasm');
    writeFileSync(source, cpp);
    const r = spawnSync(process.env.EMXX ?? 'em++', [source, ...parent.flags, '-o', wasm], {env,stdio:'inherit'});
    if (r.error) throw r.error;
    assert.equal(r.status, 0);
    builds[stem] = {stage,side,parent:directory,parentSourceSha256:parent.sourceSha256,
      sourceSha256:sha(cpp),wasmSha256:sha(readFileSync(wasm)),flags:parent.flags};
  }
}
const rules = readFileSync('src/game/wasm/white-castle.wasm');
writeFileSync(join(out,'rules.wasm'),rules);
const metadata = {builds,rulesHash:sha(rules),rulesSourceSha256:sha(rulesSource),openingHeaderSha256:sha(read('scripts/opening-link-search.hpp')),
  macroHeaderSha256:sha(read('scripts/macro-mcts.hpp')),seeds:[6112201,6112202,6112203,6112204,6112205],
  routing:{round1:'opening-link op6 including draft',round2:'stochastic macro op13',round3:'stochastic macro op13'},
  budgetMs:5000,workers:4};
writeFileSync(join(out,'mcts-build.json'), JSON.stringify(metadata,null,2)+'\n');
console.log(out);
