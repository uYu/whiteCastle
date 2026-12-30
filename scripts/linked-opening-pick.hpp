// Draft only. The ordinary die search, stock valuation, action cache and
// rule implementation are shared with the frozen adaptive engine.
namespace openingPick {
static std::array<int,10> stats{};
extern "C" int draft_stat(int i) {
  return i>=0 && i<int(stats.size()) ? stats[i] : -1;
}
using Path=vector<Action>;

// Starting rewards are public. Collapse equivalent orderings within one
// card, including trades, while retaining the actual legal path to each end.
vector<Node> packages(const State &s, SearchBudget &b) {
  vector<Node> plans;
  for(const auto &pick:legal(s)) {
    std::unordered_set<uint64_t> seen;
    Path path{pick};
    auto visit=[&](auto &&self,const State &n)->void {
      ++b.nodes;
      if(b.exhausted() || !seen.insert(positionHash(n)).second) return;
      if(turnDone(n,s)) {
        plans.push_back({n,pick,positionValue(n,s.actor),path});
        return;
      }
      for(const auto &a:legal(n)) {
        path.push_back(a);
        self(self,advance(n,a));
        path.pop_back();
      }
    };
    visit(visit,advance(s,pick));
  }
  rankNodes(plans);
  return plans;
}

// The second picker also plays first. Propose the resource package for
// EACH remaining card by looking at the first feasible die chains. This
// ranking samples its own deck, independent of all measured continuations.
vector<Path> responses(const State &s, SearchBudget &b) {
  vector<Path> paths(s.starts.size());
  vector<double> best(paths.size(),-1e99);
  for(const auto &p:packages(s,b)) {
    if(b.exhausted())break;
    const auto k=p.root.a;
    double v=0;
    for(uint32_t salt:{0xc21dc73au,0xa19d31c5u}) {
      auto n=sampleHidden(p.s,salt);
      SearchBudget fast{b.nodes,std::min(b.limit,b.nodes+3500),b.deadline};
      auto moves=planTurn(n,48,6,fast);
      if(!moves.empty())v+=moves.front().v;
    }
    if(v>best[k]){best[k]=v;paths[k]=p.path;}
  }
  return paths;
}

struct Branch {
  State start;
  linked::Candidate policy{0};
  linked::Evidence screen,train,test;
  explicit Branch(State state):start(std::move(state)){}
};
struct Pick {
  Node plan;
  vector<Branch> replies;
  explicit Pick(Node n):plan(std::move(n)){}
  // Pool outcomes per response BEFORE taking the downside. An opponent
  // cannot switch cards after seeing the sampled deck or future rolls.
  double score(int phase) const {
    double low=1e99,sum=0;
    for(const auto &r:replies) {
      double v=r.screen.mean();
      if(phase>=1 && r.train.n) v=(r.train.sum+2.*v)/(r.train.n+2.);
      if(phase>=2 && r.test.n) v=(r.test.sum+3.*v)/(r.test.n+3.);
      sum+=v;low=std::min(low,v);
    }
    return .5*(low+sum/replies.size());
  }
};

// Commit all candidates and their learned follow-ups together. The slower
// branch never gets a partial batch compared against a completed one.
bool batch(const State &s,vector<Pick> &choices,const vector<size_t> &ids,
           SearchBudget &b,int phase,uint32_t salt) {
  struct Sample { Branch *reply; linked::Observation result; };
  vector<Sample> samples;
  const Trial empty{};
  for(auto i:ids) for(auto &r:choices[i].replies) {
    if(b.exhausted())return false;
    auto world=sampleHidden(r.start,salt);
    linked::Observation x;
    if(!phase) {
      if(!rolloutPolicy(world,b,8,1) || b.exhausted())return false;
      x.margin=terminalMargin(world,s.actor);
    } else {
      // Stop the explicit tree after BOTH seats have acted. When we go
      // first, include our next full turn to evaluate the response.
      const int horizon=world.actor==s.actor ? 2 : 1;
      if(!linked::examine(std::move(world),s,empty,r.policy,b,14,horizon,
                          phase==2,false,x))return false;
    }
    samples.push_back({&r,std::move(x)});
  }
  for(auto &sample:samples) {
    auto &r=*sample.reply;
    const auto &x=sample.result;
    (phase==0?r.screen:phase==1?r.train:r.test).add(x.margin);
    for(auto [arm,seat]:x.decisions){
      ++arm->visits;
      arm->sum+=seat==s.actor?x.margin:-x.margin;
    }
  }
  ++stats[3+phase];
  stats[6]+=int(samples.size());
  return true;
}

Path choose(const State &s,SearchBudget &b) {
  stats.fill(0);
  const double begin=wc_now(), time=b.deadline-begin;
  const auto model=sampleHidden(s,0xc726e28du);
  auto plans=packages(model,b);
  if(plans.empty())return {};
  vector<Pick> choices;
  vector<vector<Path>> menu(s.starts.size());
  const bool first=s.draft.size()>1;
  for(auto &n:plans) {
    const auto k=n.root.a;
    choices.emplace_back(std::move(n));
    auto &p=choices.back();
    if(!first) p.replies.emplace_back(p.plan.s);
    else {
      // Remaining cards and their legal reward paths are identical for
      // all resource distributions on the same first pick.
      if(menu[k].empty())menu[k]=responses(p.plan.s,b);
      for(const auto &path:menu[k]) {
        auto start=p.plan.s;
        for(const auto &a:path){start=advance(std::move(start),a);++b.nodes;}
        if(start.phase!=Turn || b.exhausted())return {};
        p.replies.emplace_back(std::move(start));
      }
    }
  }
  stats[0]=int(s.starts.size());
  stats[1]=int(choices.size());
  stats[2]=int(choices.front().replies.size());
  vector<size_t> active;
  for(size_t i=0;i<choices.size();++i)active.push_back(i);
  auto rank=[&](int phase){
    std::stable_sort(active.begin(),active.end(),[&](size_t a,size_t c){
      return choices[a].score(phase)>choices[c].score(phase);
    });
  };
  // Screen every distinct package, then keep the best from each card
  // before extra variants. Unused screening time goes to the public tree.
  do {
    if(!batch(s,choices,active,b,0,0x68b813fbu+uint32_t(stats[3])*0xa341316cu))break;
  } while(wc_now()<begin+time*.32);
  if(!stats[3])return {};
  rank(0);
  const auto screened=active.front();
  vector<size_t> kept;
  for(auto i:active) if(std::none_of(kept.begin(),kept.end(),[&](size_t j){
    return choices[i].plan.root==choices[j].plan.root;}))kept.push_back(i);
  for(auto i:active) {
    if(kept.size()>=(first?4u:5u))break;
    if(std::find(kept.begin(),kept.end(),i)==kept.end())kept.push_back(i);
  }
  active=std::move(kept);
  stats[7]=int(active.size());
  stats[8]=choices[screened].plan.root.a;
  while(!b.exhausted()){
    const double start=wc_now();
    if(!batch(s,choices,active,b,1,0x16a1259bu+uint32_t(stats[4])*0x889f6d3bu))break;
    const double now=wc_now();
    if(now>=begin+time*.66 || now+4.*(now-start)>=b.deadline)break;
  }
  while(!b.exhausted())
    if(!batch(s,choices,active,b,2,0x93bc7d2du+uint32_t(stats[5])*0x83b58237u))break;
  rank(stats[5]>=3?2:stats[4]>=3?1:0);
  const auto &winner=choices[active.front()].plan;
  stats[9]=winner.root.a;
  diagnostics.candidates=int(choices.size());
  diagnostics.active=int(active.size());
  diagnostics.eliminated=diagnostics.candidates-diagnostics.active;
  diagnostics.generatedRoots=diagnostics.retainedRoots=diagnostics.comparedRoots=stats[0];
  diagnostics.candidateWorlds=1;
  diagnostics.worlds=stats[3]+stats[4]+stats[5];
  diagnostics.reason=3;
  return winner.path;
}
} // namespace openingPick
