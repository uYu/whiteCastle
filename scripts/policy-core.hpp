// Isolated policy-training core. Production C++ remains the sole rules engine.
// op9 input after encoded State:
// [width,count,maxNodes,totalMacroBudgetMs,salt,temperature,unitRandom].
// op9 output:
// [1,4096,512,16,hashLo,hashHi,nodes,elapsedMs,remainingBefore,remainingAfter,
//  legalRoots,representedRoots,count,chosenIndex,stateNnz,(stateIndex,value)*]
// then each [boundary,logit,probability,pathLength,Action*5,actionNnz,(index,value)*].
// boundary 0 is a legal partial prefix, 1 completes this action, 2 includes the
// first reveal/RNG action. Execute only the returned prefix and replan after a
// reveal using the same macro allowance. No sampled endpoint enters the model.
constexpr int POLICY_D = 512, POLICY_H = 16;
struct PolicyActionFeatures {
  std::array<float,POLICY_D> x{};
  void num(uint64_t k,float value) {
    if (value == 0) return;
    k = PublicFeatureEncoder::key(k,797);
    k = (k ^ (k >> 33)) * 0xff51afd7ed558ccdULL;
    k = (k ^ (k >> 33)) * 0xc4ceb9fe1a85ec53ULL;
    k ^= k >> 33;
    x[k & (POLICY_D-1)] += (k >> 63) ? -value : value;
  }
  explicit PolicyActionFeatures(const vector<Action> &path) {
    num(0x504c454eULL,float(path.size())/80.f);
    for (size_t step=0;step<path.size();++step) {
      const auto &a=path[step];
      const std::array<int,5> fields={a.t,a.a,a.b,a.c,a.d};
      for (int field=0;field<5;++field) {
        auto k=PublicFeatureEncoder::key(0x504f4c49ULL,int(step));
        k=PublicFeatureEncoder::key(k,field);
        k=PublicFeatureEncoder::key(k,fields[field]);
        num(k,1);
      }
    }
  }
};
std::array<float,POLICY_H> policyStateHidden(const PublicFeatureEncoder &enc) {
  auto h=std::to_array(PB1);
  for (unsigned group=0;group<enc.touched.size();++group)
    for (uint64_t bits=enc.touched[group];bits;bits&=bits-1) {
      const unsigned i=group*64+std::countr_zero(bits);
      const float x=enc.x[i];
      if (x!=0) for (int j=0;j<POLICY_H;++j) h[j]+=x*PWS[i][j];
    }
  if constexpr (POLICY_VERSION==2)
    for (float &x:h) x=std::tanh(x);
  return h;
}
double policyLogit(const std::array<float,POLICY_H> &state,const PolicyActionFeatures &action) {
  if constexpr (POLICY_VERSION==2) {
    std::array<float,POLICY_H> projected{};
    for (int i=0;i<POLICY_D;++i) if (action.x[i]!=0)
      for (int j=0;j<POLICY_H;++j) projected[j]+=action.x[i]*PWA[i][j];
    double product=0;
    for (int j=0;j<POLICY_H;++j)
      product+=double(PW2[j])*state[j]*std::tanh(projected[j]);
    return PB2+POLICY_SCORE_SCALE*product/std::sqrt(double(POLICY_H));
  }
  auto h=state;
  for (int i=0;i<POLICY_D;++i) if (action.x[i]!=0)
    for (int j=0;j<POLICY_H;++j) h[j]+=action.x[i]*PWA[i][j];
  float logit=PB2;
  for (int j=0;j<POLICY_H;++j) logit+=std::max(0.f,h[j])*PW2[j];
  return logit;
}
bool policyDraftStage(const State &s) {
  return s.phase==Draft || (s.phase==Resolve && s.round==1 && s.turn==0 &&
      std::none_of(s.pending.begin(),s.pending.end(),[](const Effect &e){return e.k==EndTurn;}));
}
bool policyTurnDone(const State &s,const State &start) {
  return turnDone(s,start) || (policyDraftStage(start) && s.phase==Turn);
}
struct PolicyMacroBudget {
  bool valid=false,draft=false;
  uint32_t seed=0;
  int round=-1,turn=-1,ordinal=-1,total=0;
  double spent=0;
};
static PolicyMacroBudget policyMacro;
extern "C" int reset_policy_core() { policyMacro={}; return 0; }
double policyAllowance(const State &s,int total) {
  const bool draft=policyDraftStage(s);
  const int ordinal=draft ? int(s.draft.size())+(s.phase==Resolve) : 0;
  const bool same=policyMacro.valid && policyMacro.seed==s.seed && policyMacro.round==s.round &&
      policyMacro.turn==s.turn && policyMacro.draft==draft && policyMacro.ordinal==ordinal;
  if (!same) policyMacro={true,draft,s.seed,s.round,s.turn,ordinal,total,0};
  else policyMacro.total=std::min(policyMacro.total,total);
  return std::max(0.0,policyMacro.total-policyMacro.spent);
}
struct PolicyCandidate {
  State state;
  vector<Action> path;
  Action root;
  double priority=0;
  int boundary=0;
};
struct PolicyEndpointKey {
  uint64_t hash=0;
  vector<int> data;
  bool same(const PolicyEndpointKey &other) const {
    // Hashes accelerate rejection only; a collision can never merge states.
    return !data.empty() && hash==other.hash && data==other.data;
  }
};
PolicyEndpointKey policyFinishedEndpointKey(const PolicyCandidate &candidate) {
  if constexpr (!POLICY_DEDUP_DETERMINISTIC_ENDPOINTS) return {};
  const State &s=candidate.state;
  if (candidate.boundary!=1 || s.confirmRewardsAfterStep>=0) return {};
  PolicyEndpointKey result;
  auto &key=result.data;
  key.reserve(256);
  auto add=[&](int value){key.push_back(value);};
  auto list=[&](const auto &values){add(int(values.size()));for (int value:values) add(value);};
  auto die=[&](const Die &d){add(d.value);add(d.color);add(d.pos);add(d.id);};
  // This key is local to one immutable sampled start and never cached across
  // calls. Beam nodes stop at their FIRST chance action (boundary 2), so every
  // boundary-1 candidate being compared has the same untouched seed, RNG and
  // hidden deck contents/order. Only their public deck counts enter this key.
  // Global card/effect tables are likewise fixed within this ABI call. Do not
  // use this representation as a general cross-state or cross-call cache key.
  // steps/log are bookkeeping here. A confirmation threshold makes steps
  // affect normalization, so that entire mode conservatively skips merging.
  add(s.confirmRewardsAfterStep);add(s.confirmRewardsMask);
  add(s.round);add(s.phase);add(s.actor);add(s.turn);add(s.clock);
  list(s.order);list(s.draft);list(s.starts);
  for (const auto &p:s.players) {
    for (int value:p.res) add(value);
    add(p.influence);add(p.arrival);add(p.card);add(p.start);add(p.turns);
    add(int(p.court.size()));for (const auto &piece:p.court){add(piece.floor);add(piece.room);}
    list(p.garden);list(p.warrior);list(p.lantern);
  }
  for (int room:s.rooms) add(room);
  for (const auto &deck:s.decks) add(int(deck.size()));
  list(s.favors);
  for (const auto &bridge:s.bridges){add(int(bridge.size()));for (const auto &d:bridge) die(d);}
  for (const auto &d:s.occupied) die(d);
  add(int(s.pending.size()));
  for (const auto &effect:s.pending){add(effect.k);add(effect.a);add(effect.b);add(effect.ref);list(effect.kids);}
  list(s.used);
  result.hash=1469598103934665603ULL;
  for (int value:key) result.hash=mix(result.hash,value);
  return result;
}
#ifdef WC_POLICY_ENDPOINT_WITNESS
// Native diagnostic builds only. Production op9 and its payload are unchanged.
struct PolicyEndpointMergeWitness {
  Action root;
  vector<Action> retained,dropped;
  int retainedBoundary=0,droppedBoundary=0;
};
static vector<PolicyEndpointMergeWitness> policyEndpointMergeWitnesses;
static size_t policyEndpointMergeCount=0,policyEndpointMergeOverflowCount=0;
static constexpr size_t POLICY_ENDPOINT_WITNESS_LIMIT=10000;
#endif
bool policyChance(const State &before,const State &after) {
  return before.rng!=after.rng || before.decks[0].size()!=after.decks[0].size() ||
      before.decks[1].size()!=after.decks[1].size();
}
PolicyCandidate policyChild(const State &before,const vector<Action> &path,
                             const Action &root,const Action &action,const State &start) {
  State next=advance(before,action);
  auto resultPath=path; resultPath.push_back(action);
  const bool chance=policyChance(before,next);
  const bool done=policyTurnDone(next,start);
  // Do not rank a reveal prefix by the sampled card or automatically resolved
  // effects behind it. Until the reveal only the known source is available.
  const double priority=chance ? value(before,start.actor) : done ? positionValue(next,start.actor)
      : value(next,start.actor)-resultPath.size()*.002;
  return {std::move(next),std::move(resultPath),root,priority,chance?2:done?1:0};
}
void rankPolicyCandidates(vector<PolicyCandidate> &candidates) {
  std::stable_sort(candidates.begin(),candidates.end(),[](const auto &a,const auto &b){return a.priority>b.priority;});
}
vector<PolicyCandidate> policyCandidates(const State &source,int width,int count,
                                         SearchBudget &budget,uint32_t salt) {
#ifdef WC_POLICY_ENDPOINT_WITNESS
  policyEndpointMergeWitnesses.clear();
  policyEndpointMergeCount=policyEndpointMergeOverflowCount=0;
#endif
  const State start=sampleHidden(source,salt);
  const auto roots=legal(start);
  // A requested candidate cap cannot remove a legal first-action class.
  width=std::max(width,int(roots.size()));
  count=std::max(count,int(roots.size()));
  // Worst-case sparse serialization is bounded by 15*pathLength+7 numbers
  // per candidate plus a dense-in-the-worst-case state. A shorter legal
  // prefix is preferable to overflowing ABI memory or dropping a root.
  const int maxPrefixLength=std::min(80,((CAP-15-2*LEARN_D)/count-7)/15);
  vector<PolicyCandidate> beam,finished,rootFallbacks;
  // Parallel keys exist only for the bounded retained finished set. Evicted
  // endpoints are forgotten; no all-seen terminal-state registry can grow with
  // the search node count. beam/root fallbacks keep their original footprint.
  vector<PolicyEndpointKey> finishedEndpoints;
  const int perRootLimit=std::max(4,count/std::max(1,int(roots.size()))+2);
  auto retainFinished=[&](PolicyCandidate candidate) {
    PolicyEndpointKey endpoint;
    if constexpr (POLICY_DEDUP_DETERMINISTIC_ENDPOINTS)
      endpoint=policyFinishedEndpointKey(candidate);
    // Endpoints are never policy inputs and finished states are not expanded.
    candidate.state=State{};
    int matching=0; size_t worst=finished.size();
    for (size_t i=0;i<finished.size();++i) if (finished[i].root==candidate.root) {
      if (finished[i].path==candidate.path) return;
      if constexpr (POLICY_DEDUP_DETERMINISTIC_ENDPOINTS) {
        if (endpoint.same(finishedEndpoints[i])) {
#ifdef WC_POLICY_ENDPOINT_WITNESS
          ++policyEndpointMergeCount;
          if (policyEndpointMergeWitnesses.size()<POLICY_ENDPOINT_WITNESS_LIMIT)
            policyEndpointMergeWitnesses.push_back({candidate.root,finished[i].path,candidate.path,
                finished[i].boundary,candidate.boundary});
          else ++policyEndpointMergeOverflowCount;
#endif
          // Keep the first representative currently retained for this root;
          // never use the label, policy logit or a later path to replace it.
          return;
        }
      }
      ++matching;
      if (worst==finished.size() || finished[i].priority<finished[worst].priority) worst=i;
    }
    if (matching<perRootLimit) {
      finished.push_back(std::move(candidate));
      if constexpr (POLICY_DEDUP_DETERMINISTIC_ENDPOINTS) finishedEndpoints.push_back(std::move(endpoint));
    } else if (candidate.priority>finished[worst].priority) {
      finished[worst]=std::move(candidate);
      if constexpr (POLICY_DEDUP_DETERMINISTIC_ENDPOINTS) finishedEndpoints[worst]=std::move(endpoint);
    }
  };
  for (const auto &a:roots) {
    if (budget.exhausted()) {
      rootFallbacks.push_back({State{},{a},a,0,0});
      continue;
    }
    auto child=policyChild(start,{},a,a,start); ++budget.nodes;
    rootFallbacks.push_back({State{},child.path,a,child.priority,child.boundary});
    if (child.boundary) retainFinished(std::move(child));
    else beam.push_back(std::move(child));
  }
  // Continue generic legal resource/payment/reward chains. Terminal prefixes
  // leave the beam immediately, so sampled information never feeds pruning.
  static SearchKeySet seen;
  for (int depth=0;depth<80 && !beam.empty() && !budget.exhausted();++depth) {
    vector<PolicyCandidate> children;
    seen.clear();
    for (const auto &node:beam) {
      if (budget.exhausted()) break;
      for (const auto &a:legal(node.state)) {
        if (budget.exhausted()) break;
        auto child=policyChild(node.state,node.path,node.root,a,start); ++budget.nodes;
        if (child.boundary || int(child.path.size())>=maxPrefixLength) retainFinished(std::move(child));
        else if (seen.insert(positionHash(child.state))) children.push_back(std::move(child));
      }
    }
    rankPolicyCandidates(children);
    vector<PolicyCandidate> kept;
    vector<Action> represented;
    for (auto &child:children) {
      if (std::find(represented.begin(),represented.end(),child.root)!=represented.end()) continue;
      represented.push_back(child.root); kept.push_back(std::move(child));
      if (int(kept.size())>=width) break;
    }
    for (auto &child:children) {
      if (int(kept.size())>=width) break;
      if (!child.path.empty()) kept.push_back(std::move(child));
    }
    beam=std::move(kept);
  }
  rankPolicyCandidates(finished);
  vector<PolicyCandidate> result;
  // First reserve one prefix for EVERY legal first action. A truncated chain
  // remains legal and can be replanned without granting a new time allowance.
  for (const auto &root:roots) {
    auto done=std::find_if(finished.begin(),finished.end(),[&](const auto &p){return p.root==root;});
    if (done!=finished.end()) {result.push_back(std::move(*done));continue;}
    auto partial=std::find_if(beam.begin(),beam.end(),[&](const auto &p){return p.root==root;});
    if (partial!=beam.end()) {result.push_back(std::move(*partial));continue;}
    auto fallback=std::find_if(rootFallbacks.begin(),rootFallbacks.end(),[&](const auto &p){return p.root==root;});
    if (fallback!=rootFallbacks.end()) result.push_back(std::move(*fallback));
  }
  // Additional complete/reveal prefixes rotate over roots. Deduplicate the
  // action prefix, including chance prefixes reached through commuting paths.
  while (int(result.size())<count) {
    bool added=false;
    for (const auto &root:roots) {
      auto next=std::find_if(finished.begin(),finished.end(),[&](const auto &p){
        return !p.path.empty() && p.root==root && std::none_of(result.begin(),result.end(),[&](const auto &r){return r.path==p.path;});
      });
      if (next==finished.end()) continue;
      result.push_back(std::move(*next)); added=true;
      if (int(result.size())>=count) break;
    }
    if (!added) break;
  }
  return result;
}
double policyNumber() {
  if (ri>=ilen || !std::isfinite(input[ri])) {invalid=true;return 0;}
  return input[ri++];
}
template<class Values> void putPolicySparse(const Values &values) {
  int count=0;
  for (float x:values) count+=x!=0;
  put(count);
  for (int i=0;i<int(values.size());++i) if (values[i]!=0) {put(i);put(values[i]);}
}
double policyRootMeanExpWeights(const vector<PolicyCandidate> &candidates,
                               const vector<double> &logits,double temperature,
                               vector<double> &weights) {
  // Raw logits remain untouched, including in the diagnostic payload. The
  // divisor depends only on the currently returned candidate set and complete
  // Action identity, never scores, routes or a selected representative.
  vector<int> counts(candidates.size(),0);
  for (size_t i=0;i<candidates.size();++i)
    for (const auto &candidate:candidates)
      counts[i]+=candidate.root==candidates[i].root;
  const double maximum=*std::max_element(logits.begin(),logits.end());
  weights.resize(logits.size());
  double normalizer=0;
  for (size_t i=0;i<logits.size();++i) {
    weights[i]=std::exp((logits[i]-maximum)/temperature)/counts[i];
    normalizer+=weights[i];
  }
  return normalizer;
}
void runPolicy(const State &s) {
  const double begin=wc_now();
  const int width=get(),count=get(),maxNodes=get(),total=get();
  const uint32_t salt=uint32_t(get());
  const double temperature=policyNumber(),unitRandom=policyNumber();
  if (invalid || width<1 || width>512 || count<1 || count>256 || maxNodes<1 || total<0 || total>10000 ||
      temperature<0 || temperature>100 || unitRandom<0 || unitRandom>=1) {invalid=true;return;}
  const auto roots=legal(s);
  if (roots.empty() || roots.size()>256) {invalid=true;return;}
  const double allowance=policyAllowance(s,total);
  // State encoding, all candidate inference, stable softmax and output belong
  // to this same call. Reserve a small slice before beam generation.
  const double reserve=std::min(25.0,std::max(3.0,allowance*.02));
  int nodes=0;
  SearchBudget budget{nodes,maxNodes,begin+std::max(0.0,allowance-reserve)};
  auto candidates=policyCandidates(s,width,count,budget,salt);
  const PublicFeatureFacts facts(s);
  const PublicFeatureEncoder stateFeatures(s,s.actor,facts);
  const auto state=policyStateHidden(stateFeatures);
  vector<PolicyActionFeatures> actionFeatures;
  vector<double> logits,probabilities;
  double maximum=-1e99;
  for (const auto &candidate:candidates) {
    actionFeatures.emplace_back(candidate.path);
    logits.push_back(policyLogit(state,actionFeatures.back()));
    if (!std::isfinite(logits.back())) { invalid=true; return; }
    maximum=std::max(maximum,logits.back());
  }
  probabilities.resize(logits.size());
  int chosen=0;
  if (temperature==0) {
    chosen=int(std::max_element(logits.begin(),logits.end())-logits.begin());
    probabilities[chosen]=1;
  } else {
    double normalizer=0;
    if constexpr (POLICY_ROOT_MEAN_EXP) {
      normalizer=policyRootMeanExpWeights(candidates,logits,temperature,probabilities);
    } else {
      for (size_t i=0;i<logits.size();++i) {
        probabilities[i]=std::exp((logits[i]-maximum)/temperature);
        normalizer+=probabilities[i];
      }
    }
    double cumulative=0;
    bool selected=false;
    for (size_t i=0;i<logits.size();++i) {
      probabilities[i]/=normalizer;
      cumulative+=probabilities[i];
      if (probabilities[i]>0 && !selected) chosen=int(i);
      if (unitRandom<cumulative && !selected) {chosen=int(i);selected=true;}
    }
  }
  const uint64_t hash=publicHash(s);
  put(1);put(LEARN_D);put(POLICY_D);put(POLICY_H);put(uint32_t(hash));put(uint32_t(hash>>32));
  put(nodes);
  const int elapsedSlot=wi;put(0);put(allowance);
  const int remainingSlot=wi;put(0);
  put(roots.size());put(roots.size());put(candidates.size());put(chosen);
  putPolicySparse(stateFeatures.x);
  for (size_t i=0;i<candidates.size();++i) {
    put(candidates[i].boundary);put(logits[i]);put(probabilities[i]);put(candidates[i].path.size());
    for (const auto &a:candidates[i].path) writeAction(a);
    putPolicySparse(actionFeatures[i].x);
  }
  const double elapsed=wc_now()-begin;
  policyMacro.spent+=elapsed;
  output[elapsedSlot]=elapsed;
  output[remainingSlot]=std::max(0.0,policyMacro.total-policyMacro.spent);
}
