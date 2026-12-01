import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export function continuationCore(source) {
  const header = name => readFileSync(new URL(name, import.meta.url), 'utf8');
  function change(old, updated) {
    assert.equal(source.split(old).length, 2, old);
    source = source.replace(old, () => updated);
  }
  change('struct UniformTree {',
    header('mcts-continuation-proposals.hpp') + '\nstruct UniformTree {');
  change('  }\n  int select(int id) const {',
    '    proposeContinuations(*this,id,source,deadline,transitions);\n  }\n  int select(int id) const {');
  change('struct UniformCache {', header('mcts-paired-choice.hpp') + '\nstruct UniformCache {');
  change('const uint64_t key=publicHash(source);\n  bool same=',
    'pairedChoice={};\n  resetContinuationProposals();\n  const uint64_t key=publicHash(source);\n  bool same=');
  change('const double deadline=begin+uniformTrace.allocated;',
    'const double deadline=begin+uniformTrace.allocated;\n  const double reviewStart=begin+uniformTrace.allocated*.65;');
  const treeLoop='  struct Step{int parent,edge,child;};\n  while(wc_now()<deadline) {';
  change(treeLoop,treeLoop+'\n    if(wc_now()>=reviewStart&&pairedChoiceReady(root))break;');
  change('if(!done){uniformTrace.incomplete++;break;}','if(!done){uniformTrace.incomplete++;continue;}');
  change('const auto &e=uniformTree.nodes[root].edges[uniformTree.best(root)];',
    'int winner=uniformTree.best(root);\n    if(wc_now()<deadline&&pairedChoiceReady(root))winner=pairedChoiceBest(source,root,winner,deadline,transitions);\n    const auto &e=uniformTree.nodes[root].edges[winner];');
  return source;
}

export function continuationDiagnostics(source) {
  // Keep existing optional operations and add an independent read-only trace.
  const gate=/\(op > 2 && op != 13[^)]*\)/;
  assert(gate.test(source));
  source=source.replace(gate, match=>match.slice(0,-1)+' && op != 21)');
  const next='  } else if(op==16){writeMacroTrace();';
  assert.equal(source.split(next).length,2);
  return source.replace(next, '  } else if(op==21){writePairedChoiceTrace();\n' + next);
}
