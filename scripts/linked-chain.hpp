// Inserted inside the frozen triple-search namespace after rankRace.
// Measurement is one-way. No reference move or test position enters search.
enum ChainStat { ExtraChains=8, Reconsidered, RescueBatches, Rescued,
                 ValidationCuts, FinalActive, RescuedWin, ChainWin };
struct ChainRecord {
  vector<Action> path;
  int stage = 0;
  bool extra = false, rescued = false;
};
static vector<ChainRecord> trace;
extern "C" int chain_path(int i, int j) {
  if (i<0 || size_t(i)>=trace.size()) return -1;
  const auto &r=trace[i];
  if (j==-1) return r.stage;
  if (j<0 || size_t(j/5)>=r.path.size()) return -1;
  const auto &a=r.path[j/5];
  return std::array<int,5>{a.t,a.a,a.b,a.c,a.d}[j%5];
}

// Exchanges can precede placement. Retain distinct first actions as before,
// then group spare continuations by the die and space actually used.
Action landing(const Node &n) {
  for (const auto &a:n.path) if (a.t==PlaceA) return a;
  return n.root;
}

template<class Admit>
void addChains(const State &source,vector<vector<Node>> &generated,
               const vector<uint32_t> &salts,vector<Trial> &trials,Admit admit) {
  struct Proposal { Node *plan; uint32_t salt; Action spot; double merit; };
  vector<Proposal> extras;
  std::unordered_set<uint64_t> endpoints;
  auto key=[](const Node &n) {
    auto a=landing(n);
    auto h=positionHash(n.s);
    for (int v:{a.t,a.a,a.b,a.c,a.d}) h=mix(h,v);
    return h;
  };
  for (const auto &t:trials) endpoints.insert(key(t.plan));
  for (size_t w=0;w<generated.size();++w) for (auto &n:generated[w]) {
    if (n.path.empty() || !turnDone(n.s,source) || !endpoints.insert(key(n)).second) continue;
    // Plan value and booked points only order proposals. No extra reward
    // enters screening or any paired terminal comparison.
    extras.push_back({&n,salts[w],landing(n),n.v+.35*realized(n.s,source.actor)});
  }
  std::stable_sort(extras.begin(),extras.end(),[](const auto &a,const auto &b){
    return a.merit>b.merit;
  });
  const size_t first=trials.size();
  const size_t room=std::min<size_t>(10,2+(first+5)/6);
  vector<Action> visited;
  for (bool diverse:{true,false}) for (const auto &e:extras) {
    if (trials.size()>=first+room) break;
    if (e.plan->path.empty()) continue;
    if (diverse && std::find(visited.begin(),visited.end(),e.spot)!=visited.end()) continue;
    const size_t prev=trials.size();
    admit(*e.plan,e.salt);
    if (trials.size()>prev) visited.push_back(e.spot);
  }
  counters[ExtraChains]=int(trials.size()-first);
}

Evidence pairedScreen(const Trial &a,const Trial &b) {
  Evidence e;
  for(size_t j=0;j<std::min(a.outcomes.size(),b.outcomes.size());++j)
    e.add(a.outcomes[j]-b.outcomes[j]);
  return e;
}

// Challenge the initial shortlist with uncertain discarded plans. The
// incumbent is always paired on *fresh* draws. Never append these draws
// to the screening arrays, whose common indices are used as paired priors.
void reconsider(const State &s,const vector<Trial> &trials,
                vector<Candidate> &choices,SearchBudget &budget,int width) {
  const size_t slots=choices.size(), incumbent=choices[0].id;
  if (slots<3 || trials.size()<=slots) return;
  struct Entry { size_t id; Evidence prior, test; double upper; };
  vector<Entry> list, outside;
  for (const auto &c:choices)
    list.push_back({c.id,pairedScreen(trials[c.id],trials[incumbent]),{},0.});
  for (size_t i=0;i<trials.size();++i) {
    if (trials[i].outcomes.empty() || std::any_of(choices.begin(),choices.end(),
        [&](const Candidate &c){return c.id==i;})) continue;
    const auto e=pairedScreen(trials[i],trials[incumbent]);
    const double u=e.mean()+1.5*e.error()+4./std::sqrt(double(e.n));
    outside.push_back({i,e,{},u});
  }
  std::stable_sort(outside.begin(),outside.end(),[](const auto &a,const auto &b){
    return a.upper>b.upper;
  });
  vector<Action> visited;
  for (bool diverse:{true,false}) for (auto &e:outside) {
    if (list.size()>=slots+3 || e.upper < -2.) break;
    if (e.id==incumbent) continue;
    const Action a=landing(trials[e.id].plan);
    if (diverse && std::find(visited.begin(),visited.end(),a)!=visited.end()) continue;
    list.push_back(e);
    visited.push_back(a);
    e.id=incumbent;
  }
  if (list.size()==slots) return;
  const double start=wc_now();
  const double until=start+.19*(budget.deadline-start);
  SearchBudget local{budget.nodes,budget.limit,until};
  // Only the incumbent and the last two incumbent-list positions need
  // fresh samples. Do not spend this slice on slots that cannot be displaced.
  const size_t fixed=slots-2;
  vector<double> margins(list.size());
  while (!local.exhausted()) {
    const uint32_t salt=0x73d28b19u ^ (uint32_t(counters[RescueBatches]+1)*0xa24baed5u);
    bool complete=true;
    for (size_t i=0;i<list.size();++i) {
      if (i && i<fixed) continue;
      State n=sampleHidden(s,salt);
      applyTrial(n,trials[list[i].id],local);
      if (!rolloutPolicy(n,local,width,2) || local.exhausted()) { complete=false; break; }
      margins[i]=terminalMargin(n,s.actor);
    }
    if (!complete) break;
    ++counters[RescueBatches];
    for (size_t i=fixed;i<list.size();++i) list[i].test.add(margins[i]-margins[0]);
  }
  if (!counters[RescueBatches]) return;
  counters[Reconsidered]=int(list.size()-slots);
  for (size_t i=slots;i<list.size();++i) trace[list[i].id].stage=1;
  if (counters[RescueBatches]<2) return;
  const int oldExtra=coverage[2];
  const size_t idExtra=oldExtra ? choices[oldExtra-1].id : incumbent;
  auto merit=[](const Entry &e){
    const double w=std::min(5.,std::sqrt(double(e.prior.n)));
    return (e.test.sum+w*e.prior.mean())/(e.test.n+w)-.5*e.test.error();
  };
  // Two open slots, compared on exactly the same additional samples.
  std::stable_sort(list.begin()+fixed,list.end(),[&](const auto &a,const auto &b){
    return merit(a)>merit(b);
  });
  coverage[2]=0;
  for(size_t i=0;i<slots;++i) {
    const auto id=list[i].id;
    if(id==idExtra && oldExtra) coverage[2]=int(i+1);
    if(trace[id].stage==1) {
      ++counters[Rescued];
      trace[id].rescued=true;
    }
    choices[i]=Candidate(id);
  }
}

struct Duel {
  Evidence usual,stress,all;
  void add(double delta,bool challenged) {
    all.add(delta);
    (challenged?stress:usual).add(delta);
  }
  double lower() const {
    const double regular=usual.lower();
    return stress.n ? .75*regular+.25*std::min(regular,stress.lower()) : regular;
  }
};

// Compare 2-4 frozen plans in common worlds. Estimate affordable width
// from measured training cost. Drop separated challengers only between
// complete batches, leaving the last pair all remaining time.
size_t verifyChains(const State &s,const vector<Trial> &trials,
                    vector<Candidate> &choices,const vector<Prior> &priors,
                    const Race &race,bool canDeepen,SearchBudget &budget,
                    int width,double start) {
  const int depth=canDeepen && (race.close || counters[Deep]) ? 3 : 2;
  vector<size_t> active{0,race.challenger};
  const double now=wc_now();
  const double unit=std::max(.001,(now-start)/(choices.size()*counters[Train]));
  struct Bound { size_t index; double mean,err; };
  vector<Bound> bounds;
  double lower=0;
  for(size_t i=1;i<choices.size();++i){
    const Evidence e{choices[i].sum,choices[i].squares,counters[Train]};
    const auto &p=priors[i];
    const double m=(e.sum+p.weight*p.mean)/(e.n+p.weight);
    lower=std::max(lower,m-e.error());
    bounds.push_back({i,m,e.error()});
  }
  std::stable_sort(bounds.begin(),bounds.end(),[](const auto &a,const auto &b){
    return a.mean-.4*a.err>b.mean-.4*b.err;
  });
  for(auto b:bounds){
    if (active.size()>=4 || (active.size()+1)*unit*5>budget.deadline-now) break;
    if (b.index!=race.challenger && b.mean+1.25*b.err+1.>=lower)
      active.push_back(b.index);
  }
  Duel pairs[5][5]{};
  while(!budget.exhausted()) {
    const bool challenge=counters[Validate]%3==2;
    const uint32_t salt=0xb1497d55u ^ (uint32_t(counters[Validate]+1)*0x27d4eb2du);
    Observation batch[5];
    bool complete=true;
    for(auto i:active) {
      auto &c=choices[i];
      if (!examine(sampleHidden(s,salt),s,trials[c.id],c,budget,width,
                   depth,true,challenge,batch[i])) { complete=false;break; }
    }
    if (!complete) break;
    ++counters[Validate];
    ++diagnostics.linkedWorlds;
    counters[Finalists]=std::max(counters[Finalists],int(active.size()));
    bool alternate=false;
    for(auto i:active) {
      trace[choices[i].id].stage=3;
      recordBranches(batch[i]);
      alternate |= batch[i].differentReply;
      for(auto j:active) if(i!=j) pairs[i][j].add(
        batch[i].margin-batch[j].margin,batch[i].differentReply||batch[j].differentReply);
    }
    counters[Alternate]+=alternate;
    if (active.size()>2 && counters[Validate]>=5) {
      const auto leader=*std::max_element(active.begin()+1,active.end(),
        [&](size_t a,size_t b){return pairs[a][0].lower()<pairs[b][0].lower();});
      active.erase(std::remove_if(active.begin()+1,active.end(),[&](size_t i){
        if (i==leader) return false;
        const auto &e=pairs[i][leader].all;
        const auto &base=pairs[i][0].all;
        return e.mean()+2.*e.error()+1.<0 || base.mean()+2.*base.error()+1.<0;
      }),active.end());
    }
  }
  if (counters[Validate]) {
    counters[FinalActive]=int(active.size());
    counters[ValidationCuts]=counters[Finalists]-counters[FinalActive];
  }
  if (diagnostics.linkedWorlds<3) return choices[0].id;
  const size_t provisional=counters[Train]>=3 && race.gain>0 ? race.challenger : 0;
  size_t winner=provisional;
  if (counters[Validate]>=3) {
    winner=0;
    double best=0.;
    for(auto i:active) if(i && pairs[i][0].usual.n>=2) {
      const auto score=pairs[i][0].lower();
      if(score>best) { best=score;winner=i; }
    }
    counters[Reversed]=winner!=provisional;
  }
  diagnostics.linkedChanged=winner!=0;
  coverage[3]=coverage[2] && winner+1==size_t(coverage[2]);
  return choices[winner].id;
}
