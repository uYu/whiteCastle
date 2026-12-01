#define main original_castle_cli
#include "../before.cpp"
#undef main
#include <cassert>

static bool isLegal(const State &s, const Action &a) {
  const auto options = legal(s);
  return std::find(options.begin(),options.end(),a)!=options.end();
}
static vector<Action> readPath() {
  int size; std::cin >> size;
  vector<Action> path(size);
  for(auto &a:path) std::cin >> a.t >> a.a >> a.b >> a.c >> a.d;
  return path;
}
// Mirror the frozen rollout choices to export every action, then compare its
// terminal state against the unmodified rollout and replay the exported path.
static void tracedRollout(State &n, vector<Action> &trace) {
  int nodes=0; SearchBudget budget{nodes,1000000000,1e100};
  for(int segment=0;n.phase!=Over && segment<60;segment++) {
    if(n.phase==Round) {
      trace.push_back({NextA}); n=advance(std::move(n),trace.back()); nodes++; continue;
    }
    SearchBudget local{nodes,std::min(budget.limit,nodes+2200),budget.deadline};
    auto plan=planTurn(n,16,1,local);
    if(turnDone(plan[0].s,n)) {
      trace.insert(trace.end(),plan[0].path.begin(),plan[0].path.end());
      n=std::move(plan[0].s); continue;
    }
    double best=-1e99; Action chosen;
    for(auto a:useful(n)) {
      auto child=advance(n,a); nodes++;
      double v=value(child,n.actor);
      if(v>best) {best=v;chosen=a;}
    }
    trace.push_back(chosen); n=advance(std::move(n),chosen);
  }
  assert(n.phase==Over);
}
int main() {
  int game,nWords,worlds;
  while(std::cin>>game>>worlds>>nWords) {
    ri=wi=0; ilen=nWords; invalid=false; record=false;
    for(int j=0;j<ilen;j++) std::cin>>input[j];
    int version=get(); readGlobals(); State initial=readState();
    if(version==2){initial.confirmRewardsAfterStep=get();initial.confirmRewardsMask=get();}
    assert(ri==ilen && !invalid && check(initial));
    for(int side=0;side<2;side++) {
      auto actions=readPath(); auto recorded=initial; vector<uint64_t> keys;
      for(auto a:actions) {
        assert(isLegal(recorded,a)); keys.push_back(publicHash(recorded));
        recorded=advance(std::move(recorded),a);
      }
      assert(turnDone(recorded,initial));
      for(int world=0;world<worlds;world++) {
        const uint32_t salt=uint32_t(9000001+world)*0x85ebca6bu;
        State n=sampleHidden(initial,salt); const State starting=n;
        vector<Action> trace;
        for(size_t j=0;j<actions.size() && publicHash(n)==keys[j];j++) {
          assert(isLegal(n,actions[j])); trace.push_back(actions[j]);
          n=advance(std::move(n),actions[j]);
        }
        int prefix=int(trace.size());
        if(!turnDone(n,initial)) {
          int nodes=0; SearchBudget local{nodes,18000,1e100};
          auto plan=planTurn(n,48,1,local);
          if(turnDone(plan[0].s,n)) trace.insert(trace.end(),plan[0].path.begin(),plan[0].path.end());
          n=std::move(plan[0].s);
        }
        auto checkState=n; int nodes=0; SearchBudget budget{nodes,1000000000,1e100};
        assert(rollout(checkState,budget,16));
        tracedRollout(n,trace);
        State replay=starting;
        for(auto a:trace) {assert(isLegal(replay,a));replay=advance(std::move(replay),a);}
        assert(publicHash(n)==publicHash(replay) && publicHash(n)==publicHash(checkState));
        assert(n.rng==replay.rng && n.decks==replay.decks && !invalid);
        std::cout<<game<<' '<<side<<' '<<world<<' '<<salt<<' '<<prefix<<' '<<n.order[0];
        for(int player:{initial.actor,1-initial.actor}) for(int item:score(n,player)) std::cout<<' '<<item;
        std::cout<<' '<<trace.size();
        for(auto a:trace) std::cout<<' '<<a.t<<' '<<a.a<<' '<<a.b<<' '<<a.c<<' '<<a.d;
        std::cout<<'\n';
      }
    }
  }
}
