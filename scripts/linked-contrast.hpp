// Included by the isolated contrast build inside namespace linked.
// Fresh dice invalidate the old policy. Look at the new public board, then
// compare two legal prefixes in the same independently resampled world. The
// actual held-out deck and RNG remain private until the choice has been made.
bool compareFresh(const State &s, const Choice &menu, SearchBudget &budget,
                  int width, const Arm *&pick, Observation &sample) {
  const Arm *other = &recommend(menu,pick);
  const auto salt = 0xd16b9e21u ^ uint32_t(s.round * 37 + s.turn);
  double margins[2]{};
  for (int k=0; k<2; ++k) {
    if (budget.exhausted()) return false;
    State n = sampleHidden(s,salt);
    for (const auto &a : (k ? other : pick)->path) {
      n = advance(std::move(n),a);
      ++budget.nodes;
    }
    // Use a narrow rollout to settle the comparison. The chosen arm is then
    // played from scratch in the untouched validation world by examine().
    if (!rolloutPolicy(n,budget,std::max(5,width/3),2) || budget.exhausted())
      return false;
    margins[k] = terminalMargin(n,s.actor);
  }
  sample.checkedSeats |= 1 << s.actor;
  ++sample.crossChecks;
  if (margins[1]>margins[0]) { pick = other; ++sample.crossChanges; }
  return true;
}

enum GroupId { Progress, StockOnly, Other, GroupCount };
GroupId groupOf(const Trial &t) {
  return t.mainAction ? Progress : t.pure ? StockOnly : Other;
}

// Keep the strongest screened representative of every observed kind. With
// spare room, include the best already realized non-stock score among the
// progress plans. Every proposed chain still competes by terminal margin.
void reserveKinds(vector<Candidate> &choices, const vector<Trial> &trials, int seat) {
  const size_t none = trials.size();
  const size_t incumbent = choices.front().id;
  std::array<size_t,GroupCount> best;
  best.fill(none);
  size_t immediate = none;
  int high = -1;
  auto ahead = [&](size_t i,size_t j) {
    if (j == none) return true;
    const auto a = trials[i].outcomes.size(), b = trials[j].outcomes.size();
    return a != b ? a>b : trials[i].rank()>trials[j].rank();
  };
  for (size_t i=0;i<none;++i) {
    const auto &t = trials[i];
    if (t.outcomes.empty()) continue;
    auto &top = best[groupOf(t)];
    if (ahead(i,top)) top=i;
    if (!t.mainAction || t.outcomes.size()!=trials[incumbent].outcomes.size()) continue;
    const auto parts = score(t.plan.s,seat);
    const int secured = parts[0]+parts[3]+parts[4]+parts[5]+parts[6];
    if (secured>high || (secured==high && ahead(i,immediate))) {
      high = secured;
      immediate = i;
    }
  }
  const size_t previous = coverage[2] ? choices[coverage[2]-1].id : none;
  coverage[2] = 0;
  vector<Candidate> kept;
  auto add = [&](size_t i) {
    if (i==none || kept.size()>=5) return;
    for (const auto &c : kept) if (c.id==i) return;
    kept.emplace_back(i);
    if (i==previous) coverage[2]=int(kept.size());
  };
  add(incumbent);
  for (size_t i : best) add(i);
  add(immediate);
  for (const auto &c : choices) add(c.id);
  choices = std::move(kept);
}

struct Duel {
  Evidence usual, stress;
  void add(double margin, bool alternate) {
    (alternate ? stress : usual).add(margin);
  }
  double lower() const {
    const double regular = usual.lower();
    return stress.n ? .75*regular + .25*std::min(regular,stress.lower()) : regular;
  }
};

size_t verifyContrasts(const State &source, const vector<Trial> &trials,
                       vector<Candidate> &choices, const vector<Prior> &priors,
                       const Race &race, bool canDeepen, SearchBudget &budget, int width) {
  const auto &first = trials[choices[0].id];
  const size_t none = choices.size();
  vector<size_t> finalists{0,race.challenger};
  auto group = [&](size_t i) { return groupOf(trials[choices[i].id]); };
  auto strength = [&](size_t i) {
    const Evidence e{choices[i].sum,choices[i].squares,counters[Train]};
    const auto p = priors[i];
    return (e.sum+p.weight*p.mean)/(e.n+p.weight) - e.error();
  };
  // A single challenger could otherwise displace every immediate alternative.
  // Preserve the strongest missing class even if the two leaders are alike.
  for (auto kind : {Progress,StockOnly,Other}) {
    if (std::any_of(finalists.begin(),finalists.end(),
                    [&](size_t i){return group(i)==kind;})) continue;
    size_t best = none;
    for (size_t i=1;i<choices.size();++i)
      if (group(i)==kind && (best==none || strength(i)>strength(best))) best=i;
    if (best!=none) finalists.push_back(best);
  }
  bool progress=false, nonProgress=false, stock=false;
  for (auto i : finalists) {
    progress |= group(i)==Progress;
    nonProgress |= group(i)!=Progress;
    stock |= group(i)==StockOnly;
  }
  // For a resource leader also challenge it with the other leading deployment
  // (screening and the deeper policy may disagree about the best chain).
  if (first.pure && progress && finalists.size()<4) {
    size_t best = none;
    for (size_t i=1;i<choices.size();++i)
      if (group(i)==Progress && std::find(finalists.begin(),finalists.end(),i)==finalists.end()
          && (best==none || strength(i)>strength(best))) best=i;
    if (best!=none) finalists.push_back(best);
  }
  const size_t count = finalists.size();
  const int horizon = canDeepen && (race.close || counters[Deep] || (stock && progress)) ? 3 : 2;
  Duel versus[4][4]{};
  while (!budget.exhausted()) {
    const bool challenge = counters[Validate] % 3 == 2;
    const uint32_t salt = 0xb1497d55u ^ (uint32_t(counters[Validate]+1)*0x27d4eb2du);
    Observation batch[4];
    bool complete = true;
    for (size_t i=0;i<count;++i) {
      auto &c = choices[finalists[i]];
      if (!examine(sampleHidden(source,salt),source,trials[c.id],c,budget,width,
                   horizon,true,challenge,batch[i])) { complete=false; break; }
    }
    if (!complete) break;
    ++counters[Validate];
    ++diagnostics.linkedWorlds;
    counters[Finalists] = int(count);
    counters[Diverse] = progress && nonProgress;
    counters[PureComparison] = first.pure && progress;
    bool changedReply = false;
    for (size_t i=0;i<count;++i) {
      recordBranches(batch[i]);
      changedReply |= batch[i].differentReply;
      for (size_t j=0;j<count;++j) if (i!=j)
        versus[i][j].add(batch[i].margin-batch[j].margin,
                         batch[i].differentReply || batch[j].differentReply);
    }
    counters[Alternate] += changedReply;
  }
  // A switch requires positive paired evidence against the incumbent. If
  // several challengers qualify, compare them directly in those same worlds.
  const size_t provisional = counters[Train]>=3 && race.gain>0 ? 1 : 0;
  size_t winner = provisional;
  if (counters[Validate]>=3) {
    winner=0;
    double strongest=-1e99;
    for (size_t i=1;i<count;++i) {
      if (versus[i][0].lower()<=0) continue;
      double worst=1e99;
      for (size_t j=0;j<count;++j) if (i!=j)
        worst=std::min(worst,versus[i][j].lower());
      if (worst>strongest) { strongest=worst; winner=i; }
    }
    counters[Reversed] = winner!=provisional;
  }
  const size_t chosen = finalists[winner];
  const auto id = choices[chosen].id;
  counters[PureFinal] = trials[id].pure;
  counters[PureToMain] = first.pure && trials[id].mainAction;
  counters[MainToPure] = first.mainAction && trials[id].pure;
  diagnostics.linkedChanged = chosen!=0;
  coverage[3] = chosen!=0 && int(chosen+1)==coverage[2];
  return id;
}
