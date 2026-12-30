// Inside linked. Extract the next deployment sequence only from simulated
// public decisions. Tested fixtures and their continuations never enter search.
enum AdvanceStat { StockProbe=16, Goals, Matched, Added, Protected,
                   ReplyPairs, DifferentLanding, ProtectedWin };
using Path = vector<Action>;
bool placementStep(const Action &a) {
  return a.t==GardenA || a.t==WarriorA || a.t==GateA || a.t==ClimbA;
}
Path goal(const Path &path) {
  Path g;
  for (auto a:path) if (placementStep(a)) g.push_back(a);
  return g;
}
bool stockOnly(const State &s,const Trial &t) {
  if (t.mainAction || !turnDone(t.plan.s,s)) return false;
  const auto &p=s.players[s.actor], &q=t.plan.s.players[s.actor];
  if (p.res[5]!=q.res[5] || p.influence!=q.influence || p.card!=q.card ||
      p.lantern.size()!=q.lantern.size() || s.favors!=t.plan.s.favors ||
      s.decks[0].size()!=t.plan.s.decks[0].size() ||
      s.decks[1].size()!=t.plan.s.decks[1].size()) return false;
  for (int r=0;r<5;++r) if (q.res[r]>p.res[r]) return true;
  return false;
}

// Advance using public proposals until the next decision for our own die.
// Re-query at each reveal. Round rewards and consecutive turns follow the core.
vector<Path> forecast(const State &s,const Trial &stock,SearchBudget &b,int width) {
  vector<Path> targets;
  if (diceUsed(s,s.actor)>=8) return targets;
  for (uint32_t w=0;w<3 && !b.exhausted();++w) {
    State n=sampleHidden(s,0xf1384b71u+w*0x73ad145bu);
    applyTrial(n,stock,b);
    bool vary=w==1;
    for(int j=0;j<48 && n.phase!=Over && !b.exhausted();++j) {
      if (n.phase==Round) {
        n=advance(std::move(n),{NextA});
        ++b.nodes;
        continue;
      }
      auto menu=propose(n,b,width*3);
      if (menu.arms.empty() || b.exhausted()) break;
      if (n.phase==Turn && n.actor==s.actor) {
        for (const auto &a:menu.arms) {
          auto g=goal(a.path);
          if (g.empty()) continue;
          if (std::find(targets.begin(),targets.end(),g)==targets.end())
            targets.push_back(std::move(g));
          if(targets.size()>=6) return targets;
        }
        break;
      }
      size_t pick=0;
      if (vary && n.actor!=s.actor && n.phase==Turn && menu.arms.size()>1) {
        pick=1;
        vary=false;
      }
      for(auto a:menu.arms[pick].path) {n=advance(std::move(n),a); ++b.nodes;}
    }
  }
  return targets;
}

// Use the longest attainable part of a future goal to propose a route, never
// as a score bonus. Stop matching at the first public information boundary.
Path reachable(const State &s,const Node &plan,SearchBudget &b) {
  State n=s;
  Path g;
  for (auto a:plan.path) {
    n=advance(std::move(n),a);
    ++b.nodes;
    if(placementStep(a)) g.push_back(a);
    if(n.rng!=s.rng || n.decks[0].size()!=s.decks[0].size() ||
       n.decks[1].size()!=s.decks[1].size()) break;
  }
  return g;
}

template<class Admit>
size_t reserveAdvance(const State &s,vector<Trial> &trials,vector<Candidate> &choices,
                      SearchBudget &budget,int width,Admit admit) {
  const size_t none=choices.size();
  if(s.phase!=Turn || choices.size()<2) return none;
  size_t stock=trials.size();
  for(const auto &c:choices) if(stockOnly(s,trials[c.id])) {stock=c.id;break;}
  if(stock==trials.size()) return none;
  counters[StockProbe]=1;
  const double start=wc_now(), left=budget.deadline-start;
  if(left<=0) return none;
  SearchBudget find{budget.nodes,budget.limit,start+left*.055};
  const auto targets=forecast(s,trials[stock],find,width);
  counters[Goals]=int(targets.size());
  size_t match=trials.size(), bestLength=0;
  double bestValue=-1e99;
  auto check=[&](const State &model,const Node &p,size_t index) {
    if(find.exhausted() || !turnDone(p.s,s)) return;
    const auto path=reachable(model,p,find);
    for(const auto &t:targets) {
      if(t.size()<bestLength || t.size()>path.size() ||
         !std::equal(t.begin(),t.end(),path.begin())) continue;
      if(t.size()>bestLength || p.v>bestValue) {
        match=index;bestLength=t.size();bestValue=p.v;
      }
    }
  };
  if (!targets.empty()) {
    for(size_t j=0;j<trials.size() && !find.exhausted();++j)
      if(trials[j].mainAction) check(sampleHidden(s,trials[j].salt),trials[j].plan,j);
    // A wider current-turn beam revisits the die, space, trades and the
    // complete reward chain. Add at most one previously unseen matched path.
    const uint32_t salt=0xd59b37afu;
    State model=sampleHidden(s,salt);
    vector<Node> plans;
    if(!find.exhausted()) plans=planTurn(model,192,192,find);
    const auto oldSize=trials.size();
    for(size_t j=0;j<plans.size() && !find.exhausted();++j)
      check(model,plans[j],oldSize+j);
    if(bestLength && match>=oldSize) {
      auto &plan=plans[match-oldSize];
      const auto it=std::find_if(trials.begin(),trials.end(),
          [&](const Trial &t){return t.plan.path==plan.path;});
      if(it!=trials.end()) match=size_t(it-trials.begin());
      else {
        admit(plan,salt);
        match=oldSize;
        trace.push_back({trials.back().plan.path,0,true,false});
        diagnostics.candidates=int(trials.size());
        ++counters[ExtraChains]; counters[Added]=1;
      }
    }
    counters[Matched]=bestLength>0;
  }
  // Compare target match, fast leader and strongest static deployment on
  // common fresh worlds. The remaining review always keeps its own budget.
  vector<size_t> options;
  auto include=[&](size_t i){
    if(i<trials.size() && trials[i].mainAction &&
       std::find(options.begin(),options.end(),i)==options.end())options.push_back(i);
  };
  if(bestLength)include(match);
  for(const auto &c:choices) if(trials[c.id].mainAction){include(c.id);break;}
  size_t best=trials.size();
  for(size_t i=0;i<trials.size();++i) if(trials[i].mainAction &&
      (best==trials.size() || trials[i].plan.v>trials[best].plan.v)) best=i;
  include(best);
  if(options.empty())return none;
  SearchBudget race{budget.nodes,budget.limit,start+left*.15};
  vector<double> sums(options.size()),scores(options.size());
  for(uint32_t w=0;options.size()>1 && !race.exhausted();++w) {
    bool complete=true;
    for(size_t k=0;k<options.size();++k) {
      State n=sampleHidden(s,0x4d689c07u+w*0x8dc598f7u);
      applyTrial(n,trials[options[k]],race);
      if(!rolloutPolicy(n,race,width,2) || race.exhausted()){complete=false;break;}
      scores[k]=terminalMargin(n,s.actor);
    }
    if(!complete) break;
    for(size_t k=0;k<options.size();++k)sums[k]+=scores[k];
  }
  size_t pick=options[std::max_element(sums.begin(),sums.end())-sums.begin()];
  for(size_t i=0;i<choices.size();++i)if(choices[i].id==pick) return i;
  // Never replace the screening leader or the stock route being tested.
  size_t slot=choices.size()-1;
  if(choices[slot].id==stock && slot>1)--slot;
  if(choices[slot].id==stock)return none;
  if(coverage[2]==int(slot+1))coverage[2]=0;
  choices[slot]=Candidate(pick);
  return slot;
}
