// Included after macroPrefix and before UniformTree. Legacy policy stays intact.
using MacroSampler=StochasticPrefixSampler<State,Action>;
struct StochasticTrace {
  int attempts=0,accepted=0,duplicates=0,expanded=0,evaluated=0,emitted=0,highWater=0;
  double elapsed=0;
  vector<vector<Action>> paths;
  vector<double> masses,gumbels;
  vector<int> novel;
};
static StochasticTrace stochasticTrace;
static std::unique_ptr<MacroSampler> stochasticSampler;
static double stochasticAllowance=0;
void resetStochastic() {
  // Codec pools may be rebuilt for each real decision. Never retain State
  // objects across calls; only the search's public action plans cross calls.
  stochasticSampler.reset();stochasticTrace={};stochasticAllowance=0;
}
template<class Tree> void proposeStochastic(Tree &tree,int root,const State &source,
                                           double deadline,int &transitions) {
  if(stochasticTrace.elapsed>=stochasticAllowance||wc_now()>=deadline)return;
  if(stochasticSampler&&stochasticSampler->exhausted())return;
  const int desired=8+int(std::sqrt(double(uniformTrace.iterations))*.5);
  if(stochasticTrace.emitted>=desired)return;
  const double begin=wc_now(),stop=std::min(deadline,begin+std::min(20.0,stochasticAllowance-stochasticTrace.elapsed));
  const State canonical=sampleHidden(source,0);
  if(!stochasticSampler) {
    uint64_t key=publicHash(canonical);stochasticSampler=std::make_unique<MacroSampler>(canonical,uint32_t(key)^uint32_t(key>>32)^0x73ab91e5u,.1);
  }
  while(stochasticTrace.emitted<desired&&wc_now()<stop) {
    stochasticTrace.attempts++;MacroSampler::Sample sample{};
    bool found=stochasticSampler->next(sample,stop,[]{return wc_now();},
      [](const State &s){return legal(s);},[&](const State &s,const Action &a){
        auto next=advance(s,a);transitions++;
        const bool terminal=macroChance(s,next)||turnDone(next,canonical);
        // One generic score temperature; no profession/resource exceptions.
        const double logWeight=value(next,canonical.actor)/4.0;
        return MacroSampler::Evaluation{std::move(next),logWeight,terminal};
      });
    stochasticTrace.expanded=stochasticSampler->expanded;stochasticTrace.evaluated=stochasticSampler->evaluated;
    stochasticTrace.emitted=stochasticSampler->emitted;stochasticTrace.highWater=stochasticSampler->highWater;
    if(!found)break;
    stochasticTrace.paths.push_back(sample.path);stochasticTrace.masses.push_back(sample.logMass);stochasticTrace.gumbels.push_back(sample.gumbel);
    bool duplicate=false;for(const auto &e:tree.nodes[root].edges)if(e.prepared&&e.path==sample.path){duplicate=true;break;}
    stochasticTrace.novel.push_back(!duplicate);
    if(duplicate){stochasticTrace.duplicates++;continue;}
    auto &first=tree.nodes[root].firstActions;auto it=std::find(first.begin(),first.end(),sample.path[0]);
    if(it==first.end()){macroTrace.invalidPaths++;continue;}
    const double bias=value(sample.state,source.actor)-value(canonical,source.actor);
    tree.insert(root,macroPrefix(canonical,sample.path,int(it-first.begin()),bias,transitions));stochasticTrace.accepted++;
  }
  stochasticTrace.elapsed+=wc_now()-begin;
}
void writeStochasticTrace() {
  put(1);put(stochasticTrace.attempts);put(stochasticTrace.accepted);put(stochasticTrace.duplicates);
  put(stochasticTrace.expanded);put(stochasticTrace.evaluated);put(stochasticTrace.emitted);put(stochasticTrace.highWater);put(stochasticTrace.elapsed);
  put(stochasticTrace.paths.size());
  for(size_t i=0;i<stochasticTrace.paths.size();i++){put(stochasticTrace.masses[i]);put(stochasticTrace.gumbels[i]);put(stochasticTrace.novel[i]);put(stochasticTrace.paths[i].size());for(const auto &a:stochasticTrace.paths[i])writeAction(a);}
}
