// Adapter only. All valuation, beam-chain and rollout policy functions are
// copied byte-for-byte from strongest legacy 1041 by the builder.
struct LegacyMctsTrace {
  int rootPlans=0, candidateChains=0, heuristicActions=0, rollouts=0;
  int policyTransitions=0, heuristicFallbacks=0;
};
static LegacyMctsTrace legacyMctsTrace;
static double legacyMctsDeadline=0;
static bool legacyBuildingRoot=false;
static int *legacyTransitionCount=nullptr;

void legacyGuideNode(UniformNode &node,const State &source) {
  if(source.phase==Over)return;
  // Never evaluate or plan against the actual private deck order/RNG.
  const State canonical=sampleHidden(source,0);
  const double base=value(canonical,source.actor);
  for(auto &edge:node.edges) {
    if(wc_now()>=legacyMctsDeadline)break;
    auto next=advance(canonical,edge.action);++*legacyTransitionCount;
    edge.legacyBias=value(next,source.actor)-base;
    legacyMctsTrace.heuristicActions++;
  }
  if(legacyBuildingRoot) {
    vector<std::pair<Action,double>> preferred;
    const double begin=wc_now();
    // Same three-world, width128/count16 action-chain proposals as normal
    // legacy search. These guide the tree; they never remove legal roots.
    for(int world=0;world<3&&wc_now()<legacyMctsDeadline;world++) {
      const uint32_t salt=world==0?0:uint32_t(world)*0xc2b2ae35u;
      SearchBudget budget{*legacyTransitionCount,*legacyTransitionCount+20000,
        std::min(legacyMctsDeadline,begin+500.0*(world+1)/3)};
      const State sampled=sampleHidden(source,salt);
      auto plans=planTurn(sampled,128,16,budget);legacyMctsTrace.rootPlans++;
      for(const auto &plan:plans) {
        legacyMctsTrace.candidateChains++;
        if(!turnDone(plan.s,sampled))continue;
        const double advantage=plan.v-positionValue(sampled,source.actor);
        auto found=std::find_if(preferred.begin(),preferred.end(),[&](const auto &p){return p.first==plan.root;});
        if(found==preferred.end())preferred.push_back({plan.root,advantage});
        else found->second=std::max(found->second,advantage);
      }
    }
    for(auto &edge:node.edges)for(const auto &p:preferred)if(edge.action==p.first)edge.legacyBias=p.second;
  }
  std::stable_sort(node.edges.begin(),node.edges.end(),[](const auto &a,const auto &b){return a.legacyBias>b.legacyBias;});
}

bool legacyTerminalRollout(State &state,double deadline,int &transitions) {
  legacyMctsTrace.rollouts++;
  const int before=transitions;
  SearchBudget budget{transitions,2147483647,deadline};
  const bool complete=rollout(state,budget,16); // unchanged legacy normal policy
  legacyMctsTrace.policyTransitions+=transitions-before;
  return complete;
}
