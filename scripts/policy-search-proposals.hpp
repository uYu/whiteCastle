// Controlled policy-as-candidate-selector experiment. Both modes generate and
// evaluate the same frozen public prefix pool, then retain one heuristic safety
// prefix and the same number of extra prefixes for every legal first action.
// Only the ranking of those extra slots differs. Terminal comparison follows
// the legacy common-world, complete-batch, paired-elimination search.
//
// op11 input after State: [width,poolCount,totalMacroMs,mode,extrasPerRoot].
// mode 0: original per-root safety; mode 1: first legacy full-plan proposal per root.
// Both modes construct the same union pool and pay the same full inference cost.
// op11 output ABI 1:
// [1,Action5,nodes,elapsed,allowance,remaining,allocated,reserved,
//  generationMs,inferenceMs,rolloutMs,legalRoots,poolCount,selectedCount,
//  comparedRoots,completeWorlds,rollouts,incompleteWorlds,cacheHit,
//  inferenceCalls,chosenPoolId,activeCount,eliminatedCount,fallback,exactStop,
//  generationNodes,generationComplete,poolHashLo,poolHashHi]
// then legalRoots rows [Action5,baselinePoolId,extraCount,extraPoolIds...]
// then poolCount rows [rootIndex,boundary,priority,logit,selectionRole,
//  visits,mean,firstOutcome,exact,active,pathLength,Action5...].
// selectionRole: 0 not selected, 1 common heuristic safety prefix, 2 extra.
// A candidate's outcomes are published only for fully completed common worlds.
struct PairedPolicyTrial {
  int poolId=-1,rootIndex=-1,role=0;
  double logit=0,sum=0,exactValue=0;
  vector<double> outcomes;
  bool exact=false,active=false;
  double mean() const { return outcomes.empty()?0:sum/outcomes.size(); }
};
struct PairedPolicyCache {
  bool valid=false,draft=false,hasLast=false,hasSearched=false;
  uint32_t seed=0;
  int round=-1,turn=-1,ordinal=-1,mode=-1,width=0,count=0,extras=0,lastStep=-1;
  uint64_t lastKey=0;
  Action lastAction{};
  vector<Action> path;
  vector<uint64_t> keys;
  size_t cursor=0;
};
static PairedPolicyCache pairedPolicyCache;
extern "C" int reset_policy_search_paired() {
  policyMacro={};pairedPolicyCache={};return 0;
}
bool pairedPolicyWorse(const PairedPolicyTrial &best,const PairedPolicyTrial &other) {
  const int n=int(best.outcomes.size());
  if(n<6 || best.outcomes.size()!=other.outcomes.size())return false;
  double sum=0,squares=0;
  for(int j=0;j<n;++j){
    const double d=best.outcomes[j]-other.outcomes[j];sum+=d;squares+=d*d;
  }
  const double variance=std::max(0.0,(squares-sum*sum/n)/(n-1));
  return sum/n>2.5*std::sqrt(variance/n)+1.;
}
// Common, network-independent fallback. Sampled reveal results never rank a
// chance-boundary action; this is the same public one-step heuristic in both
// arms, including when no complete terminal comparison fits in the allowance.
Action pairedPolicyFallback(const State &s,const vector<Action> &roots,int &nodes) {
  const State publicSample=sampleHidden(s,0);
  Action result=roots[0];double best=-1e99;
  for(const auto &action:roots){
    auto child=policyChild(publicSample,{},action,action,publicSample);++nodes;
    if(child.priority>best){best=child.priority;result=action;}
  }
  return result;
}
struct PublicProposalSet {
  vector<PolicyCandidate> prefixes;
  int worlds=0,plans=0,nodes=0;
  double elapsedMs=0;
  bool complete=true;
};
PublicProposalSet legacyPublicProposals(const State &s,int &nodes,double deadline) {
  PublicProposalSet result;
  const double begin=wc_now();const int before=nodes;
  vector<vector<Node>> generated;
  vector<uint32_t> salts;
  for(int world=0;world<3;++world){
    const uint32_t salt=world==0?0:uint32_t(world)*0xc2b2ae35u;
    SearchBudget budget{nodes,nodes+20000,deadline};
    generated.push_back(legacyProposalPlanTurn(sampleHidden(s,salt),128,16,budget));
    salts.push_back(salt);++result.worlds;
    // A fixed generation quota is allowed; only the whole-action deadline
    // makes the proposal pool temporally incomplete.
    if(wc_now()>=deadline){result.complete=false;break;}
  }
  vector<vector<Action>> fullPaths;
  for(size_t row=0;row<16 && fullPaths.size()<24;++row){
    for(size_t world=0;world<generated.size() && fullPaths.size()<24;++world){
      if(row>=generated[world].size())continue;
      auto &plan=generated[world][row];
      if(plan.path.empty() || std::find(fullPaths.begin(),fullPaths.end(),plan.path)!=fullPaths.end())continue;
      fullPaths.push_back(plan.path);
      const State start=sampleHidden(s,salts[world]);
      if(!turnDone(plan.s,start))continue; // Do not label the planner fallback a complete plan.
      ++result.plans;State next=start;vector<Action> prefix;int boundary=0;
      for(const auto &action:plan.path){
        const auto actions=legal(next);
        if(std::find(actions.begin(),actions.end(),action)==actions.end()){invalid=true;return result;}
        auto after=advance(next,action);++nodes;prefix.push_back(action);
        const bool chance=policyChance(next,after),done=policyTurnDone(after,s);
        next=std::move(after);boundary=chance?2:done?1:0;
        if(boundary)break;
      }
      if(!boundary || prefix.empty()){invalid=true;return result;}
      if(std::none_of(result.prefixes.begin(),result.prefixes.end(),[&](const auto &p){return p.path==prefix;}))
        result.prefixes.push_back({State{},std::move(prefix),plan.root,plan.v,boundary});
    }
  }
  result.nodes=nodes-before;result.elapsedMs=wc_now()-begin;return result;
}
void runPolicySearchPaired(const State &s) {
  const double begin=wc_now();
  const int width=get(),requestedCount=get(),totalMs=get(),mode=get(),extras=get();
  if(invalid || width<1 || width>512 || requestedCount<1 || requestedCount>256 ||
      totalMs<0 || totalMs>10000 || (mode!=0 && mode!=1) || extras!=0){
    invalid=true;return;
  }
  const auto roots=legal(s);
  if(roots.empty() || roots.size()>256){invalid=true;return;}
  const bool draft=policyDraftStage(s);
  const int ordinal=draft?int(s.draft.size())+(s.phase==Resolve):0;
  const bool sameMacro=policyMacro.valid && policyMacro.seed==s.seed &&
      policyMacro.round==s.round && policyMacro.turn==s.turn &&
      policyMacro.draft==draft && policyMacro.ordinal==ordinal;
  const double allowance=policyAllowance(s,totalMs);
  const uint64_t publicKey=publicHash(s);
  auto &cache=pairedPolicyCache;
  const bool matchingCache=sameMacro && cache.valid && cache.seed==s.seed && cache.round==s.round &&
      cache.turn==s.turn && cache.draft==draft && cache.ordinal==ordinal &&
      cache.mode==mode && cache.width==width && cache.count==requestedCount &&
      cache.extras==extras && s.steps>=cache.lastStep;
  if(!matchingCache){
    cache={};cache.valid=true;cache.seed=s.seed;cache.round=s.round;cache.turn=s.turn;
    cache.draft=draft;cache.ordinal=ordinal;cache.mode=mode;cache.width=width;
    cache.count=requestedCount;cache.extras=extras;
  }
  // The first actual search keeps the scaled 600 ms reserve even if one or
  // more unique/cache choices came first. A later revealed continuation spends
  // the SAME balance and leaves at most 10%/100 ms for another reveal. Cheap
  // calls neither reset the allowance nor consume the initial-search marker.
  const double reserve=!cache.hasSearched?std::min(600.0,allowance*.12)
      :std::min(100.0,allowance*.1);
  const double allocated=std::max(0.0,allowance-reserve);
  const double deadline=begin+std::max(0.0,allocated-2.0);
  int nodes=0,rollouts=0,incomplete=0,inferenceCalls=0,cacheHit=0;
  int comparedRoots=0,completeWorlds=0,eliminated=0,fallback=0,exactStop=0;
  int generationNodes=0,generationComplete=1,chosenPoolId=-1;
  double generationMs=0,inferenceMs=0,rolloutMs=0;
  uint64_t poolHash=1469598103934665603ULL;
  vector<PolicyCandidate> pool;
  PublicProposalSet proposals;
  int originalPoolCount=0,appendedProposals=0,proposalRoots=0,usedProposalRoots=0;
  vector<int> originalIds(roots.size(),-1),proposalIds(roots.size(),-1),proposalPoolIds;
  vector<PairedPolicyTrial> trials;
  vector<int> baselines(roots.size(),-1);
  vector<vector<int>> extraIds(roots.size());
  vector<size_t> active;
  Action selected=roots[0];
  const bool duplicate=cache.hasLast && cache.lastStep==s.steps && cache.lastKey==publicKey &&
      std::find(roots.begin(),roots.end(),cache.lastAction)!=roots.end();
  const bool prefixHit=cache.cursor<cache.keys.size() && cache.keys[cache.cursor]==publicKey &&
      std::find(roots.begin(),roots.end(),cache.path[cache.cursor])!=roots.end();
  if(duplicate){selected=cache.lastAction;cacheHit=1;}
  else if(prefixHit){selected=cache.path[cache.cursor++];cacheHit=1;}
  else if(roots.size()==1){selected=roots[0];}
  else if(allocated<25.){selected=pairedPolicyFallback(s,roots,nodes);fallback=1;}
  else {
    cache.hasSearched=true;
    const int generationLimit=std::max(20000,int(roots.size())*1200);
    SearchBudget generation{nodes,generationLimit,deadline};
    const uint32_t generationSalt=uint32_t(s.round*113+s.turn*17);
    const double generationBegin=wc_now();
    pool=policyCandidates(s,width,requestedCount,generation,generationSalt);
    generationComplete=!generation.exhausted();
    if(pool.empty()){invalid=true;return;}
    originalPoolCount=int(pool.size());
    for(size_t root=0;root<roots.size();++root){
      auto it=std::find_if(pool.begin(),pool.end(),[&](const auto &p){return p.root==roots[root];});
      if(it==pool.end()){invalid=true;return;}originalIds[root]=int(it-pool.begin());
    }
    proposals=legacyPublicProposals(s,nodes,deadline);
    if(invalid)return;
    generationComplete=generationComplete && proposals.complete;
    for(auto &candidate:proposals.prefixes){
      auto it=std::find_if(pool.begin(),pool.end(),[&](const auto &p){return p.path==candidate.path;});
      const int id=it==pool.end()?int(pool.size()):int(it-pool.begin());
      auto root=std::find(roots.begin(),roots.end(),candidate.root);
      if(root==roots.end()){invalid=true;return;}
      if(proposalIds[root-roots.begin()]<0){proposalIds[root-roots.begin()]=id;++proposalRoots;}
      proposalPoolIds.push_back(id);
      if(it==pool.end()){pool.push_back(std::move(candidate));++appendedProposals;}
    }
    generationMs=wc_now()-generationBegin;generationNodes=nodes;
    const double inferenceBegin=wc_now();
    const PublicFeatureFacts facts(s);
    const auto hidden=policyStateHidden(PublicFeatureEncoder(s,s.actor,facts));
    trials.resize(pool.size());
    for(size_t i=0;i<pool.size();++i){
      auto &trial=trials[i];trial.poolId=int(i);
      auto root=std::find(roots.begin(),roots.end(),pool[i].root);
      if(root==roots.end() || pool[i].path.empty()){invalid=true;return;}
      trial.rootIndex=int(root-roots.begin());
      trial.logit=policyLogit(hidden,PolicyActionFeatures(pool[i].path));++inferenceCalls;
      if(!std::isfinite(trial.logit)){invalid=true;return;}
      poolHash=mix(poolHash,trial.rootIndex);poolHash=mix(poolHash,pool[i].boundary);
      poolHash=mix(poolHash,int(pool[i].path.size()));
      for(const auto &a:pool[i].path){
        poolHash=mix(poolHash,a.t);poolHash=mix(poolHash,a.a);poolHash=mix(poolHash,a.b);
        poolHash=mix(poolHash,a.c);poolHash=mix(poolHash,a.d);
      }
    }
    // Both arms pay for every identical forward pass. The original per-root
    // first prefix is a shared safety plan, regardless of its network score.
    for(size_t root=0;root<roots.size();++root){
      vector<size_t> candidates;
      for(size_t i=0;i<trials.size();++i)if(trials[i].rootIndex==int(root))candidates.push_back(i);
      if(candidates.empty()){invalid=true;return;}
      const size_t safety=size_t(mode==1 && proposalIds[root]>=0?proposalIds[root]:originalIds[root]);
      baselines[root]=int(safety);trials[safety].role=1;trials[safety].active=true;
      if(mode==1 && proposalIds[root]>=0)++usedProposalRoots;
    }
    inferenceMs=wc_now()-inferenceBegin;
    // Common original-pool order removes a second, mode-dependent scheduling
    // change from this experiment. Only the retained extra IDs may differ.
    for(size_t i=0;i<trials.size();++i)if(trials[i].active)active.push_back(i);
    SearchBudget budget{nodes,1000000000,deadline};
    const double rolloutBegin=wc_now();
    while(!budget.exhausted()){
      vector<double> batch;vector<bool> batchExact;
      batch.reserve(active.size());batchExact.reserve(active.size());
      bool complete=true,allExact=true;
      const uint32_t worldSalt=uint32_t(completeWorlds+1)*0x85ebca6bu;
      for(size_t id:active){
        if(budget.exhausted()){complete=false;break;}
        auto &trial=trials[id];
        if(trial.exact){batch.push_back(trial.exactValue);batchExact.push_back(true);continue;}
        State next=sampleHidden(s,worldSalt);
        bool chanceFree=true;
        for(const auto &action:pool[id].path){
          if(budget.exhausted()){complete=false;break;}
          const auto legalActions=legal(next);
          if(std::find(legalActions.begin(),legalActions.end(),action)==legalActions.end()){
            invalid=true;return;
          }
          auto after=advance(next,action);++nodes;
          if(policyChance(next,after))chanceFree=false;
          next=std::move(after);
        }
        if(!complete)break;
        const bool exact=next.phase==Over && chanceFree;
        if(!policyTurnDone(next,s)){
          SearchBudget continuation{nodes,std::min(budget.limit,nodes+18000),budget.deadline};
          auto plans=planTurn(next,48,1,continuation);
          if(plans.empty()){complete=false;break;}
          next=std::move(plans[0].s);
        }
        if(!rollout(next,budget,16)){complete=false;break;}
        ++rollouts;
        const double score=total(next,s.actor)-total(next,1-s.actor);
        batch.push_back(score);batchExact.push_back(exact);allExact=allExact && exact;
      }
      // Partial last worlds are deliberately discarded for ALL candidates.
      // A late lucky sample cannot enter the final ranking on its own.
      if(!complete || batch.size()!=active.size()){++incomplete;break;}
      for(size_t j=0;j<active.size();++j){
        auto &trial=trials[active[j]];trial.sum+=batch[j];trial.outcomes.push_back(batch[j]);
        if(batchExact[j]){trial.exact=true;trial.exactValue=batch[j];}
      }
      ++completeWorlds;comparedRoots=int(roots.size());
      std::stable_sort(active.begin(),active.end(),[&](size_t a,size_t b){
        return trials[a].mean()>trials[b].mean();
      });
      if(allExact){exactStop=1;break;}
      if(active.size()>2){
        const size_t best=active[0];vector<size_t> kept;
        for(size_t id:active){
          if(kept.size()<2 || !pairedPolicyWorse(trials[best],trials[id]))kept.push_back(id);
          else{trials[id].active=false;++eliminated;}
        }
        active=std::move(kept);
      }
      // No fixed world/node quota terminates an unresolved dice comparison.
      // At least two survivors keep using the remaining shared allowance.
    }
    rolloutMs=wc_now()-rolloutBegin;
    if(completeWorlds>0){
      // Survivors have exactly the same committed world sequence/count.
      // Eliminated candidates' older, smaller sample means never re-enter.
      chosenPoolId=int(active[0]);selected=pool[chosenPoolId].path[0];
      cache.path=pool[chosenPoolId].path;cache.keys.clear();cache.cursor=1;
      State expected=sampleHidden(s,generationSalt);
      for(const auto &action:cache.path){
        cache.keys.push_back(publicHash(expected));expected=advance(std::move(expected),action);
      }
    } else {
      selected=pairedPolicyFallback(s,roots,nodes);fallback=1;
      cache.path.clear();cache.keys.clear();cache.cursor=0;
    }
  }
  cache.hasLast=true;cache.lastKey=publicKey;cache.lastStep=s.steps;cache.lastAction=selected;
  // Prefix serialization is cheaper than op9's bounded sparse features. The
  // original generator's 80-action cap leaves this payload below CAP even for
  // 256 candidates; check the exact length rather than rely on silent put().
  size_t needed=44+roots.size()*2+proposalPoolIds.size();
  for(const auto &ids:extraIds)needed+=7+ids.size();
  for(const auto &candidate:pool)needed+=11+candidate.path.size()*5;
  if(needed>size_t(CAP)){invalid=true;return;}
  put(2);writeAction(selected);put(nodes);
  const int elapsedSlot=wi;put(0);put(allowance);
  const int remainingSlot=wi;put(0);
  put(allocated);put(reserve);put(generationMs);put(inferenceMs);put(rolloutMs);
  put(roots.size());put(pool.size());
  put(std::count_if(trials.begin(),trials.end(),[](const auto &trial){return trial.role!=0;}));
  put(comparedRoots);put(completeWorlds);put(rollouts);put(incomplete);put(cacheHit);
  put(inferenceCalls);put(chosenPoolId);put(active.size());put(eliminated);put(fallback);put(exactStop);
  put(generationNodes);put(generationComplete);put(uint32_t(poolHash));put(uint32_t(poolHash>>32));
  for(size_t i=0;i<roots.size();++i){
    writeAction(roots[i]);put(baselines[i]);put(extraIds[i].size());
    for(int id:extraIds[i])put(id);
  }
  for(size_t i=0;i<pool.size();++i){
    const auto &trial=trials[i];put(trial.rootIndex);put(pool[i].boundary);put(pool[i].priority);
    put(trial.logit);put(trial.role);put(trial.outcomes.size());put(trial.mean());
    put(trial.outcomes.empty()?0:trial.outcomes[0]);put(trial.exact);put(trial.active);
    put(pool[i].path.size());for(const auto &action:pool[i].path)writeAction(action);
  }
  put(originalPoolCount);put(proposals.elapsedMs);put(proposals.nodes);put(proposals.worlds);
  put(proposals.plans);put(appendedProposals);put(proposalRoots);put(usedProposalRoots);
  for(int id:originalIds)put(id);for(int id:proposalIds)put(id);
  put(proposalPoolIds.size());for(int id:proposalPoolIds)put(id);
  const double elapsed=wc_now()-begin;policyMacro.spent+=elapsed;
  output[elapsedSlot]=elapsed;output[remainingSlot]=std::max(0.0,policyMacro.total-policyMacro.spent);
}
