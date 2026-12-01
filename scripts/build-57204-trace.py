"""Add read-only trace and forced, same-policy rescore operations to the frozen match core."""
import json
import os
import tempfile
import subprocess
from pathlib import Path
from hashlib import sha256

base=Path('outputs/plain-15v10-20261119')
out=Path('outputs/search-57204-20261119')
out.mkdir(exist_ok=True)
source=(base/'build/experiment.cpp').read_text()
# Validate the entire derived source against the frozen production source and known match-only edits.
protocol=json.loads((base/'protocol.json').read_text())
assert sha256((base/'build/experiment.wasm').read_bytes()).hexdigest()==protocol['search']
original=Path('native/white_castle.cpp').read_text()
assert sha256(original.encode()).hexdigest()==protocol['base']
cut=original[original.index('  // Keep numerical bests'):original.index('  diagnostics.active = int(active.size());')]
expected=original.replace(cut,'').replace('Action search(const State &s, int difficulty, int &nodes) {','static int diceBudgetMs=10000;\nextern "C" int set_search_budget_ms(int n){if(n!=15000&&n!=10000)return -1;diceBudgetMs=n;return 0;}\nAction search(const State &s, int difficulty, int &nodes) {').replace('const double totalBudget = difficulty == 2 ? 8000 : 5000;','const double totalBudget = cached.diceStarted ? diceBudgetMs : 10000;')
assert expected==source
def patch(a,b):
    global source
    assert source.count(a)==1,a
    source=source.replace(a,b)
# Reuse the production prefix, continuation and rollout literally for each held-out sample.
start=source.index('        auto n = sampleHidden(s, uint32_t(world + 1)')
end=source.index('        double v = total(n, index)', start)
body=source[start:end].replace('uint32_t(world + 1) * 0x85ebca6bu','salt').replace('trials[i]','trial')
body=body.replace('if (!rollout(n, budget, difficulty == 2 ? 24 : 16)) {\n          complete = false;\n          break;\n        }','if (!rollout(n, budget, difficulty == 2 ? 24 : 16)) return false;')
patch('static int diceBudgetMs=', '''struct BatchStamp{double ms; vector<size_t> active;size_t best;};
static vector<BatchStamp> stamps;
static vector<Trial> fixedPool;
static bool tracing=false;
static bool rescore(const State &s,const Trial &trial,uint32_t salt,int difficulty){
  int nodes=0;const int limit=1000000000;SearchBudget budget{nodes,limit,1e100};
  bool exactBatch=true;
'''+body+'''
  (void)exactBatch;
  if(n.phase!=Over)return false;
  for(int side:{s.actor,1-s.actor}) for(int item:score(n,side))put(item);
  put(n.order[0]==s.actor);
  return true;
}
static int diceBudgetMs=''')
patch('        active = std::move(kept);\n      }\n    }','        active = std::move(kept);\n      }\n      if(tracing) stamps.push_back({wc_now()-begin,active,best});\n    }')
# trials is accessed by the return expression; keep it in place, copying only after clock accounting.
patch('  return deliver(trials[best].plan.root);','  if(tracing)fixedPool=trials;\n  return deliver(trials[best].plan.root);')
patch('op > 4 || difficulty','op > 6 || difficulty')
patch('  if (op == 0) {','''  if(op==5){
    tracing=true;stamps.clear();int nodes=0;
    const Action a=search(s,difficulty,nodes);tracing=false;writeAction(a);put(nodes);
    put(diagnostics.allowanceMs);put(diagnostics.reason);put(fixedPool.size());
    for(const auto &t:fixedPool){put(t.salt);put(t.plan.path.size());for(auto act:t.plan.path)writeAction(act);
      put(t.outcomes.size());for(auto value:t.outcomes)put(value);}
    put(stamps.size());for(const auto &w:stamps){put(w.ms);put(w.best);put(w.active.size());for(auto i:w.active)put(i);}
  }else if(op==6){
    int i=get();uint32_t salt=uint32_t(get());if(i<0||i>=int(fixedPool.size())||!rescore(s,fixedPool[i],salt,difficulty))return -6;
  }else if (op == 0) {''')
cpp=out/'trace.cpp';cpp.write_text(source)
flags=json.loads(Path('native/wasm-build.json').read_text())['flags']
flags=[f.replace('"_run"]','"_run","_set_search_budget_ms"]') if f.startswith('-sEXPORTED_FUNCTIONS') else f for f in flags]
subprocess.run(['em++',str(cpp),*flags,'-o',str(out/'trace.wasm')],env={**os.environ,'EM_CACHE':tempfile.gettempdir()+'/whitecastle-emscripten-cache'},check=True)
