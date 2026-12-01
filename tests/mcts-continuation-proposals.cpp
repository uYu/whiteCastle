#include <cassert>
#include <iostream>
#include <set>
#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include "../scripts/macro-mcts.hpp"
#include "../scripts/mcts-continuation-proposals.hpp"

int main() {
  effects={make(Gain,0,1),make(Gain,1,1)};
  cards={{1,0,{0,1}},{1,1,{1,0}}};
  auto choice=make(Choice); choice.kids={0,1};
  State start; start.phase=Resolve; start.round=1; start.turn=0; start.order={0,1};
  start.players[0].start=0;
  start.pending={choice,choice,choice,make(EndTurn)};
  int transitions=0;
  UniformTree tree;
  int id=tree.add(start,transitions);
  const auto sampled=sampleHidden(start,0);
  auto root=tree.nodes[id].firstActions;
  assert(root.size()==2);
  // Pre-existing route 0,1,0 reaches the same public state as 0,0,1.
  tree.insert(id,macroPrefix(sampled,{root[0],root[1],root[0]},0,0,transitions));
  resetContinuationProposals();
  proposeContinuations(tree,id,start,wc_now()+5000,transitions);
  const auto &trace=continuationProposalTrace;
  assert(trace.groups==2 && trace.inserted==5 && trace.generated==8 && trace.duplicates==3);
  for(int g=0;g<2;g++) {
    std::set<uint64_t> ends;
    for(const auto &edge:tree.nodes[id].edges)if(edge.group==g) {
      assert(edge.prepared && edge.boundary==1 && edge.path.size()==3);
      State state=sampled;
      for(const auto &a:edge.path)state=advance(state,a);
      assert(turnDone(state,sampled)); assert(ends.insert(publicHash(state)).second);
    }
    assert(ends.size()==3);
  }
  // Future choices exist past the draw. Every generated plan stops exactly
  // on the draw, regardless of the order of the actual hidden cards.
  start.decks[0]={0,1}; start.pending={choice,choice,make(RefillRoom,0),choice,make(EndTurn)};
  vector<vector<Action>> previous;
  for(int run=0;run<2;run++) {
    std::reverse(start.decks[0].begin(),start.decks[0].end());
    tree={}; id=tree.add(start,transitions); resetContinuationProposals();
    proposeContinuations(tree,id,start,wc_now()+5000,transitions);
    vector<vector<Action>> paths;
    for(const auto &edge:tree.nodes[id].edges) {
      assert(edge.prepared && edge.boundary==2 && edge.path.size()==2);
      State state=start;
      for(size_t i=0;i<edge.path.size();i++) {
        State after=advance(state,edge.path[i]);
        assert(macroChance(state,after)==(i==1)); state=std::move(after);
      }
      assert(state.phase==Resolve); paths.push_back(edge.path);
    }
    assert(paths.size()==4);
    if(run)assert(previous==paths);
    previous=std::move(paths);
  }
  resetContinuationProposals();
  const int before=transitions;
  proposeContinuations(tree,id,start,wc_now()-1,transitions);
  assert(transitions==before && continuationProposalTrace.expanded==0);
  assert(!invalid);
  std::cout<<"2 first actions, 3 distinct complete endpoints each; commuting paths merged; 4 reveal boundaries verified; expired deadline respected\n";
}
