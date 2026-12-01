#include <cassert>
#include <iostream>
#define main white_castle_protocol_main
#include HORIZON_SOURCE
#undef main
#ifndef HORIZON_END_ROUND
#define HORIZON_END_ROUND 2
#endif

int main() {
  std::cin >> ilen;
  for(int i=0;i<ilen;i++)std::cin >> input[i];
  ri=0;invalid=false;
  assert(get()==1);readGlobals();
  const State initial=readState();
  assert(!invalid&&check(initial));
  constexpr int endRound=HORIZON_END_ROUND;
#ifdef TEST_DRAFT_STAGE
  assert(realSearchEndRound(initial,false)==draftSearchEndRound);
  State setup=initial;setup.phase=Resolve;
  assert(realSearchEndRound(setup,false)==draftSearchEndRound);
  setup.phase=Turn;
  assert(realSearchEndRound(setup,false)==2);
  setup.phase=Resolve;
  assert(realSearchEndRound(setup,true)==2);
  setup.turn=1;
  assert(realSearchEndRound(setup,false)==2);
  setup.turn=6;
  assert(realSearchEndRound(setup,false)==2);
  setup.round=2;setup.turn=0;
  assert(realSearchEndRound(setup,false)==0);
#endif
  State leaf=initial;leaf.round=endRound+1;leaf.phase=Turn;leaf.turn=0;
  leaf.pending.clear();leaf.draft.clear();leaf.players[0].res[0]=4;
  assert(roundHorizonReached(leaf,endRound));
  assert(!roundHorizonReached(leaf,0));
  State before=leaf;before.round=endRound;before.phase=Round;before.turn=6;
  assert(!roundHorizonReached(before,endRound));
  State terminal=leaf;terminal.phase=Over;
  assert(!roundHorizonReached(terminal,endRound));
  UniformTree tree;tree.perspective=0;tree.endRound=endRound;int transitions=0;
  const int id=tree.add(leaf,transitions);
  assert(!tree.nodes[id].solved&&tree.nodes[id].edges.empty()&&transitions==0);
  roundHorizonTrace={};
  const double estimate=roundHorizonValue(leaf,0,true);
  assert(estimate==positionValue(leaf,0));
  assert(std::abs(estimate-tree.terminal(leaf))>.01);
  assert(roundHorizonTrace.cutoffReturns==1&&roundHorizonTrace.treeCutoffs==1);
  assert(roundHorizonTrace.pendingCutoffs==0);

  // Round-2 automatic garden points must be included before the cutoff.
  State settlement=before;settlement.order={0,1};settlement.actor=0;
  settlement.pending.clear();settlement.players[0].turns=3;settlement.players[1].turns=3;
  settlement.players[0].garden=vector<int>{0};settlement.players[1].garden=vector<int>{};
  assert(!settlement.bridges[0].empty());gardens[0].bridge=0;
  const int effect=effects.size();effects.push_back(make(Gain,5,7));gardens[0].effect=effect;
  const int oldPoints=settlement.players[0].res[5];
  int nodes=0;SearchBudget budget{nodes,1000000,wc_now()+10000};
  State after=settlement;assert(rollout(after,budget,16,endRound));
  assert(after.round==endRound+1&&after.phase==Turn&&after.turn==0&&after.pending.empty());
  assert(after.players[0].res[5]==oldPoints+7);
  assert(after.players[0].turns==0&&after.players[1].turns==0);

  // Optional choices inside round-end rewards must also finish before cutoff.
  effects[effect]=make(Resource,2);
  State choices=advance(settlement,{NextA});
  assert(choices.round==endRound&&choices.phase==Resolve);
  assert(!roundHorizonReached(choices,endRound));
  const int resources=choices.players[0].res[0]+choices.players[0].res[1]+choices.players[0].res[2];
  nodes=0;SearchBudget choiceBudget{nodes,1000000,wc_now()+10000};
  assert(rollout(choices,choiceBudget,16,endRound));
  assert(choices.round==endRound+1&&choices.phase==Turn&&choices.turn==0&&choices.pending.empty());
  assert(choices.players[0].res[0]+choices.players[0].res[1]+choices.players[0].res[2]==resources+2);
  assert(!invalid);
  std::cout << "Round " << endRound << " horizon includes garden points and choices, and never proves a heuristic leaf exact\n";
}
