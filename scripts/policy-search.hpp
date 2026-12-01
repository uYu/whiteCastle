// Experimental root PUCT over public action prefixes, with real C++ terminal rollouts.
// This is candidate Monte Carlo search, not a deep MCTS tree or a learned value head.
struct GuidedTrial {
  vector<Action> path;
  Action root;
  double logit=0,prior=0,sum=0,rawSum=0;
  int visits=0;
  bool exact=false;
};
struct GuidedCache {
  vector<Action> path;
  vector<uint64_t> keys;
  size_t cursor=0;
  int mode=-1;
};
static GuidedCache guidedCache;
extern "C" int reset_policy_search() { policyMacro={};guidedCache={};return 0; }
void runPolicySearch(const State &s) {
  const double begin=wc_now();
  const int width=get(),count=get(),totalBudgetMs=get(),mode=get();
  const double exploration=policyNumber();
  if(invalid || width<1 || width>512 || count<1 || count>256 || totalBudgetMs<0 || totalBudgetMs>10000 ||
      (mode!=0 && mode!=1) || exploration<=0 || exploration>10){invalid=true;return;}
  const auto roots=legal(s);
  if(roots.empty() || roots.size()>256){invalid=true;return;}
  const double allowance=policyAllowance(s,totalBudgetMs);
  int nodes=0,rollouts=0,unfinished=0,inferenceCalls=0,cacheHit=0,comparedRoots=0;
  vector<GuidedTrial> trials;
  size_t best=0;
  Action selected=roots[0];
  const uint64_t key=publicHash(s);
  auto cached=guidedCache.mode==mode && guidedCache.cursor<guidedCache.keys.size() &&
      guidedCache.keys[guidedCache.cursor]==key &&
      std::find(roots.begin(),roots.end(),guidedCache.path[guidedCache.cursor])!=roots.end();
  if(cached){selected=guidedCache.path[guidedCache.cursor++];cacheHit=1;}
  else if(roots.size()==1){selected=roots[0];}
  else {
    const double deadline=begin+std::max(0.0,allowance-2.0);
    SearchBudget budget{nodes,1000000000,deadline};
    SearchBudget generation{nodes,1000000000,std::min(deadline,begin+std::min(500.0,allowance*.15))};
    // Same public candidate generator in both arms; no tactical rules or route filters.
    auto candidates=policyCandidates(s,width,count,generation,uint32_t(s.round*113+s.turn*17));
    const PublicFeatureFacts facts(s);
    const auto hidden=policyStateHidden(PublicFeatureEncoder(s,s.actor,facts));
    double maximum=-1e99;
    for(auto &candidate:candidates){
      GuidedTrial trial;
      trial.root=candidate.root;trial.path=std::move(candidate.path);
      trial.logit=policyLogit(hidden,PolicyActionFeatures(trial.path));++inferenceCalls;
      if(!std::isfinite(trial.logit)){invalid=true;return;}
      maximum=std::max(maximum,trial.logit);trials.push_back(std::move(trial));
    }
    if(trials.empty()){invalid=true;return;}
    double normalizer=0;
    // The uniform arm performs the same forward pass, then discards logits.
    for(auto &trial:trials){trial.prior=mode ? std::max(1e-12,std::exp(trial.logit-maximum)) : 1.;normalizer+=trial.prior;}
    for(auto &trial:trials)trial.prior/=normalizer;
    best=size_t(std::max_element(trials.begin(),trials.end(),[](const auto &a,const auto &b){return a.prior<b.prior;})-trials.begin());
    vector<Action> covered;
    while(!budget.exhausted()){
      size_t next=trials.size();
      // First complete one terminal comparison per legal first action, choosing
      // its highest-prior continuation. Priors cannot remove a legal root.
      for(size_t i=0;i<trials.size();++i){
        if(std::find(covered.begin(),covered.end(),trials[i].root)!=covered.end())continue;
        if(next==trials.size() || trials[i].prior>trials[next].prior)next=i;
      }
      if(next==trials.size()){
        double bestPriority=-1e99;
        for(size_t i=0;i<trials.size();++i){
          const auto &trial=trials[i];if(trial.exact)continue;
          const double q=trial.visits ? trial.sum/trial.visits : 0.;
          const double priority=q+exploration*trial.prior*std::sqrt(double(rollouts+1))/(trial.visits+1);
          if(priority>bestPriority){bestPriority=priority;next=i;}
        }
      }
      if(next==trials.size())break; // Every retained candidate has an exact terminal score.
      auto &trial=trials[next];
      State n=sampleHidden(s,uint32_t(trial.visits+1)*0x85ebca6bu);
      bool chanceFree=true;
      for(const auto &a:trial.path){
        const auto choices=legal(n);
        if(std::find(choices.begin(),choices.end(),a)==choices.end()){invalid=true;return;}
        auto after=advance(n,a);++nodes;
        if(policyChance(n,after))chanceFree=false;
        n=std::move(after);
      }
      const bool exact=n.phase==Over && chanceFree;
      if(!rollout(n,budget,16)){++unfinished;break;}
      const double raw=total(n,s.actor)-total(n,1-s.actor);
      trial.sum+=std::tanh(raw/20.);trial.rawSum+=raw;++trial.visits;++rollouts;trial.exact=exact;
      if(std::find(covered.begin(),covered.end(),trial.root)==covered.end())covered.push_back(trial.root);
    }
    comparedRoots=int(covered.size());
    bool found=false;
    for(size_t i=0;i<trials.size();++i)if(trials[i].visits){
      if(!found || trials[i].rawSum/trials[i].visits>trials[best].rawSum/trials[best].visits){best=i;found=true;}
    }
    selected=trials[best].path[0];
    guidedCache={};guidedCache.mode=mode;guidedCache.path=trials[best].path;
    State expected=sampleHidden(s,0);
    for(const auto &a:guidedCache.path){guidedCache.keys.push_back(publicHash(expected));expected=advance(std::move(expected),a);}
    guidedCache.cursor=1;
  }
  put(1);writeAction(selected);put(nodes);
  const int elapsedSlot=wi;put(0);put(allowance);
  const int remainingSlot=wi;put(0);
  put(roots.size());put(trials.size());put(comparedRoots);put(rollouts);put(unfinished);put(inferenceCalls);put(cacheHit);
  put(trials.empty()?0:trials[best].visits);
  put(trials.empty()||!trials[best].visits?0:trials[best].rawSum/trials[best].visits);
  // Archive the real priors and visit counts for interpretation and ablation checks.
  for(const auto &trial:trials){writeAction(trial.root);put(trial.logit);put(trial.prior);put(trial.visits);put(trial.rawSum);put(trial.exact);}
  const double elapsed=wc_now()-begin;policyMacro.spent+=elapsed;
  output[elapsedSlot]=elapsed;output[remainingSlot]=std::max(0.0,policyMacro.total-policyMacro.spent);
}
