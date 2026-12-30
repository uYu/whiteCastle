// Internal to the archived three-die policy. Only public menus are ranked.
// Prefixes which turn over a card end at the reveal, just like the parent.
enum ExtraStat { ReplyTests=8, Alternatives, ReplyCount, DiceCount,
                 Adapted, RiskAdjusted, TrainedReplies, LaterRanks };
using Histogram = std::array<int,132>;
static Histogram selectedForecast{};
extern "C" int robust_count(int i) {
  return i>=0 && i<int(selectedForecast.size()) ? selectedForecast[i] : -1;
}
int placement(const Arm &a) {
  for (const auto &step : a.path)
    if (step.t==PlaceA) return (2*step.a+step.b)*11+step.c;
  return -1;
}

// The first arm is the ordinary chain planner's choice. Put high-ranked
// plans using other dice ahead of extra slots for an already exposed die.
// Keep the original menu intact for later exchanges after a reveal.
void diversify(Choice &menu) {
  if (menu.arms.size()<2) return;
  std::array<bool,66> seen{};
  std::array<bool,6> dice{};
  vector<Arm> distinct;
  for (int pass=0;pass<2;++pass) {
    for (const auto &a:menu.arms) {
      const int k=placement(a);
      if (k<0 || seen[k] || (!pass && dice[k/11])) continue;
      distinct.push_back(a); seen[k]=true; dice[k/11]=true;
      if (distinct.size()==12) break;
    }
    if (distinct.size()==12) break;
  }
  if (distinct.size()>1) menu.arms=std::move(distinct);
}

// Explore distinct full replies and revisit the most promising ones. Their
// backed-up rewards already have the opponent's sign.
Arm &exploreReply(Choice &menu) {
  int n=0;
  for (const auto &a:menu.arms) n+=a.visits;
  const size_t count=std::min(menu.arms.size(),size_t(4+n/4));
  for (size_t i=0;i<count;++i) if (!menu.arms[i].visits) return menu.arms[i];
  return menu.select();
}

// Every second pair probes a less likely response. Rank using discovery
// evidence only, then rotate over dice and locations. The rank schedule is
// common to both finalists and independent of either rollout's private RNG.
const Arm &replyFor(const Choice &menu, int batch, int &rank) {
  const auto *best=&recommend(menu);
  rank=0;
  if (!(batch%2) || menu.arms.size()<2) return *best;
  vector<const Arm*> others;
  for (const auto &a:menu.arms) if (&a!=best) others.push_back(&a);
  auto merit=[](const Arm *a){
    return a->visits ? a->sum/a->visits-4./std::sqrt(double(a->visits)) : -1e99;
  };
  std::stable_sort(others.begin(),others.end(),[&](const Arm *a,const Arm *b){
    return merit(a)>merit(b);
  });
  // Keep the next strongest, then prioritize unexplored dice before
  // testing a second location for the same die.
  vector<const Arm*> ordered;
  std::array<bool,6> used{};
  int k=placement(*best);
  if(k>=0)used[k/11]=true;
  for (auto a:others) {
    k=placement(*a);
    if (!ordered.empty() && (k<0 || used[k/11])) continue;
    ordered.push_back(a);
    if (k>=0) used[k/11]=true;
  }
  for (auto a:others)
    if(std::find(ordered.begin(),ordered.end(),a)==ordered.end())ordered.push_back(a);
  rank=1+int(size_t(batch/2)%ordered.size());
  return *ordered[rank-1];
}

// If discovery never compared two continuations for this observed reply,
// privately re-sample the public board and settle a small two-plan comparison.
// Memoize only the chosen index within this decision, never a sampled state.
bool bestFollow(const State &s, const Choice &menu, SearchBudget &budget,
                int width, const Arm *&arm, Candidate &candidate, uint64_t key) {
  if (menu.arms.size()<2) return true;
  if (std::count_if(menu.arms.begin(),menu.arms.end(),
                    [](const Arm &a){ return a.visits>0; })>=2) return true;
  auto &cache=candidate.adapted;
  const auto hit=cache.find(key);
  if (hit!=cache.end() && hit->second<menu.arms.size()) {
    arm=&menu.arms[hit->second];
    return true;
  }
  const auto *other=&recommend(menu,arm);
  const uint32_t salt=0x45291a87u ^ uint32_t(s.turn + 7*s.round);
  double margins[2]{};
  for (int i=0;i<2;++i) {
    if (budget.exhausted())return false;
    State t=sampleHidden(s,salt);
    for (const auto &a:(i?other:arm)->path) {
      t=advance(std::move(t),a); ++budget.nodes;
    }
    if (!rolloutPolicy(t,budget,std::max(5,width/3),2) || budget.exhausted()) return false;
    margins[i]=terminalMargin(t,s.actor);
  }
  if(margins[1]>margins[0]) arm=other;
  if(cache.size()<256) cache.emplace(key,size_t(arm-menu.arms.data()));
  return true;
}

struct ReplyProfile {
  Histogram counts{};
  std::array<bool,6> dice{};
  // Pool ranks into regular / first alternative / other alternatives.
  // Small groups are shrunk by two pooled observations. Both candidates
  // incur the same downside test, regardless of what their plan contains.
  double sum=0, groupSum[3]{};
  int n=0, groupN[3]{};
  void record(const Observation &s) {
    const int group=std::min(s.replyRank,2);
    ++n; sum+=s.margin; ++groupN[group]; groupSum[group]+=s.margin;
    if (s.nextCode>=0) ++counts[66+s.nextCode];
    if (s.replyCode<0) return;
    ++counters[ReplyTests];
    counters[Alternatives]+=s.replyRank>0;
    counters[LaterRanks]+=s.replyRank>1;
    counters[Adapted]+=s.adaptive;
    counters[TrainedReplies]+=s.trained;
    if (++counts[s.replyCode]==1) ++counters[ReplyCount];
    if (!dice[s.replyCode/11]) { ++counters[DiceCount];dice[s.replyCode/11]=true; }
  }
  double downside() const {
    if (n<3) return 0.;
    const double average=sum/n;
    double worst=average;
    for(int j=0;j<3;++j) if(groupN[j])
      worst=std::min(worst,(groupSum[j]+2.*average)/(groupN[j]+2.));
    return average-worst;
  }
};
