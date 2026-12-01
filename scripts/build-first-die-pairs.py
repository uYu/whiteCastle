import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
out=Path('outputs/first-die-match-20261119')
src=Path('outputs/opening-select-value-20261118')
build=next(x for x in json.loads((src/'build.json').read_text())['builds'] if x['name']=='new')
code=(src/'cores/new.cpp').read_text()
assert hashlib.sha256(code.encode()).hexdigest()==build['sourceSha256']
def patch(a,b):
    global code
    assert code.count(a)==1,a
    code=code.replace(a,b)
patch('using std::vector;', 'static double realClock(){return wc_now();}\nstatic double clockScale=1.;\n#define wc_now() (realClock()*clockScale)\nusing std::vector;')
marker='Action openingSearch(const State &source,int difficulty,int &nodes) {'
patch(marker,'static bool firstDieCall=false;\nstatic int reviewBefore,reviewWorlds;\nstatic vector<int> reviewCounts,reviewReps;\nint firstDieReview(const State&,int,int,double);\n'+marker+'\n  const bool runReview=firstDieCall;firstDieCall=false;')
patch('SearchBudget budget{nodes,1000000000,begin+openingTrace.allowance};','SearchBudget budget{nodes,1000000000,begin+(runReview?std::min(2700.,openingTrace.allowance):openingTrace.allowance)};')
patch('const int best=openingBest(root);openingTrace.chosen=best;','int best=openingBest(root);if(runReview){reviewBefore=best;best=firstDieReview(source,root,best,begin+openingTrace.allowance-20.); }openingTrace.chosen=best;')
patch('void writeOpeningTrace() {',Path('scripts/first-die-reply-check.hpp').read_text()+'\nvoid writeOpeningTrace() {')
patch('op != 6 && op != 7','op != 6 && op != 7 && op != 11')
patch('} else if(op==6) {','''} else if(op==11) {
    firstDieCall=true;int nodes=0;double begin=realClock();auto a=openingSearch(s,difficulty,nodes);
    writeAction(a);put(nodes);put(realClock()-begin);put(77);
    if(openingTrace.root<0){put(-1);put(-1);put(0);put(0);}
    else{
      put(reviewBefore);put(openingTrace.chosen);put(reviewWorlds);
      const auto &edges=openingTree.nodes[openingTrace.root].edges;put(edges.size());
      for(int i=0;i<int(edges.size());++i){const auto &e=edges[i];put(i);put(e.visits);put(e.linkedVisits[s.actor]);put(e.visits?e.sum/e.visits:0);
        put(std::find(reviewReps.begin(),reviewReps.end(),i)!=reviewReps.end()?reviewWorlds:0);put(reviewCounts[i]);put(e.path.size());for(const auto &v:e.path)writeAction(v);}
    }
  } else if(op==6) {''')
cpp=out/'match-b.cpp';cpp.write_text(code)
subprocess.run(['em++',str(cpp),*build['flags'],'-o',str(out/'match-b.wasm')],env={**os.environ,'EM_CACHE':tempfile.gettempdir()+'/whitecastle-emscripten-cache'},check=True)
