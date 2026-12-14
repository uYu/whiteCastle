#define WC_HYBRID
#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include <cassert>

int main() {
  using namespace hybrid;
  for (bool reverse : {true,false}) {
    for (bool root : {true,false}) {
      Tree tree(0,16,1000);
      tree.states.push_back({0});
      tree.states.front().admit({{ResourceA,0}});
      Edge arm{};
      for (int i=0; i<2; ++i) {
        Sample s;
        s.terminal = (bool(i) == reverse) ? 10 : 0;
        if (root) s.chance = true;
        else s.legs.push_back({0,0,true});
        tree.commit(arm,s);
      }
      const auto &edge=root ? arm : tree.states.front().edges.front();
      assert(edge.estimate==5 && edge.visits==2 && !edge.solved);
    }
  }
  Decision d{0};
  assert(d.admit({{ResourceA,0},{ChooseA,0}}));
  assert(d.admit({{ResourceA,0},{ChooseA,1}}));
  assert(!d.admit({{ResourceA,0},{ChooseA,1}}));
  assert(d.admit({{ResourceA,1}}));
  assert(d.edges.size()==3 && d.replies.size()==2);
  d.visits=1;
  d.edges[0].update(5,5,false,false);
  assert(d.select(0)==2); // a distinct first action before another continuation
  d.visits=2;
  d.edges[2].update(-5,-5,false,false);
  assert(d.select(0)==1 && d.select(1)==2);

  // One refill, two distinct legal payoffs. A second decision is made
  // *after* observing the draw. The pre-draw plan must not contain it.
  effects={make(Gain,5,1),make(Gain,5,9)};
  cards={{0,0,{0}}, {0,0,{1}}};
  State s;
  s.phase=Resolve; s.round=3; s.turn=5; s.order={0,1};
  s.decks[0]={0,1};
  s.pending={make(Resource,1),make(RefillRoom,0),make(Castle,-1),make(EndTurn)};
  int nodes=0;
  SearchBudget budget{nodes,1000000,wc_now()+10000};
  for(int seat:{0,1}) {
    for(int pass=0;pass<2;++pass) {
      std::reverse(s.decks[0].begin(),s.decks[0].end());
      Solver solver{seat};
      auto answer=solver.visit(s,-inf,inf,budget);
#if WC_HYBRID_REV >= 22
      assert(answer.valid && answer.value==(seat ? -5 : 5) && answer.path.size()==1);
      assert(trace.draws>=2 && trace.expectations>0);
#else
      assert(!answer.valid);
#endif
    }
  }
#if WC_HYBRID_REV >= 22
  Solver limited{0};
  SearchBudget cut{nodes,nodes+2,budget.deadline};
  assert(!limited.visit(s,-inf,inf,cut).valid);
  assert(limited.exact.find(observation(s))==limited.exact.end());
  assert(limited.visit(s,-inf,inf,budget).value==5);
  auto revealed=advance(s,{ResourceA,0});
  Solver window{0};
  auto bounded=window.visit(revealed,-inf,0,budget);
  assert(bounded.valid && window.exact.empty());
  int before=trace.bounds;
  window.visit(revealed,-inf,0,budget);
  assert(trace.bounds==before+1);
  auto answer=window.visit(revealed,-inf,inf,budget);
  assert(answer.valid && answer.value==1 && !answer.path.empty());
#endif
  assert(!invalid);
  std::cout<<"OK revision "<<WC_HYBRID_REV<<"\n";
}
