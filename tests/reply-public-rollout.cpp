#include <cassert>
#define main whitecastle_cli_main
#include "../native/white_castle.cpp"
#undef main

namespace {
struct Decision {
  uint64_t observation;
  vector<int> deck;
  int room;
  uint32_t rng;
};
vector<Decision> decisions;
vector<Action> played;
size_t firstDraw=0;
auto tracedPlan(const State &scratch,int width,int count,SearchBudget &budget) {
  decisions.push_back({publicHash(scratch),scratch.decks[0],scratch.rooms[0],scratch.rng});
  return planTurn(scratch,width,count,budget);
}
State tracedAdvance(State world,const Action &action) {
  const auto moves=legal(world);
  assert(std::find(moves.begin(),moves.end(),action)!=moves.end());
  played.push_back(action);
  const auto before=world.decks[0].size();
  world=advance(std::move(world),action);
  if(!firstDraw && world.decks[0].size()!=before)firstDraw=played.size();
  return world;
}
}
#define planTurn tracedPlan
#define advance tracedAdvance
#include "../scripts/reply-public-rollout.hpp"
#undef advance
#undef planTurn

int main() {
  effects={make(Gain,0,1),make(Gain,1,1)};
  cards={{1,0,{0,1}},{1,1,{1,0}}};
  auto choose=make(Choice); choose.kids={0,1};
  State state; state.phase=Resolve; state.round=3; state.turn=5; state.order={0,1};
  state.decks[0]={0,1};
  state.pending={choose,choose,make(RefillRoom,0),choose,make(EndTurn)};
  vector<Action> firstPrefix;
  Decision firstScratch{};
  for(int i=0;i<3;i++) {
    std::reverse(state.decks[0].begin(),state.decks[0].end());
    state.rng+=391;
    if(i==2)state.seed+=7907;
    decisions.clear(); played.clear(); firstDraw=0;
    State world=state;
    int nodes=0,replans=0;
    SearchBudget budget{nodes,20000,wc_now()+5000};
    assert(replyPublicRollout(world,budget,replans));
    assert(world.phase==Over && !invalid && world.decks[0].size()==1);
    assert(firstDraw==2 && played.size()==3);
    assert(replans==2 && decisions.size()==2);
    assert(decisions[1].room==state.decks[0].front() && world.rooms[0]==state.decks[0].front());
    const vector<Action> prefix(played.begin(),played.begin()+firstDraw);
    if(i) {
      assert(prefix==firstPrefix);
      if(i==1)assert(decisions[0].observation==firstScratch.observation);
      assert(decisions[0].rng==firstScratch.rng && decisions[0].deck==firstScratch.deck);
    } else {
      firstPrefix=prefix; firstScratch=decisions[0];
    }
  }
  State world=state;
  int nodes=0,replans=0;
  SearchBudget expired{nodes,10000,wc_now()-1};
  assert(!replyPublicRollout(world,expired,replans));
  assert(!nodes && !replans && world.steps==state.steps);
  world.pending={make(Resource,1),make(EndTurn)};
  SearchBudget noWork{nodes,0,wc_now()+5000};
  assert(!replyPublicRollout(world,noWork,replans) && world.phase!=Over);
  world.phase=Over;
  assert(replyPublicRollout(world,noWork,replans));
}
