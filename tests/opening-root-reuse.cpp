#include <cassert>
#include <iostream>
#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#ifdef OPENING_JOINT
#include "../scripts/opening-joint-search.hpp"
#else
#include "../scripts/opening-link-search.hpp"
#endif

int main() {
  std::cin >> ilen;
  for (int i=0; i<ilen; ++i) std::cin >> input[i];
  assert(get()==1);
  readGlobals();
  State state=readState();
  assert(!invalid && check(state));
  // Real opening from seed 41708, through its first dice decision.
  const Action draft[]={{DraftA,0},{ChooseA,3},{TradeA,2},{ChooseA,1},{ChooseA,0},
                        {DraftA,1},{ChooseA,0},{ResourceA,0},{ResourceA,0},{ChooseA,0}};
  for (const auto &action:draft) {
    const auto actions=legal(state);
    assert(std::find(actions.begin(),actions.end(),action)!=actions.end());
    state=advance(std::move(state),action);
  }
  assert(state.phase==Turn);
  int nodes=0;
  SearchBudget full{nodes,1000000000,1e30};
  SearchBudget expired{nodes,1000000000,0};
#ifdef OPENING_JOINT
  auto root=[&]{return openingRoot(state,full,publicHash(state));};
  auto child=[&](SearchBudget &budget){return openingAdd(state,budget);};
#else
  OpeningLinkContext ctx;
  openingContext(state,ctx);
  auto root=[&]{return openingRoot(state,full,ctx,openingKey(state,ctx));};
  auto child=[&](SearchBudget &budget){return openingAdd(state,budget,ctx);};
#endif
  const OpeningNode cold=openingTree.nodes[root()];
  assert(cold.proposalsReady);
  for (bool cutOff:{true,false}) {
    openingTree={};
    const int id=child(cutOff?expired:full);
    auto &warm=openingTree.nodes[id];
    if(cutOff)assert(!warm.proposalsReady && warm.edges.size()<cold.edges.size());
    const size_t oldSize=warm.edges.size();
    warm.visits=11;
    auto &visited=warm.edges[0];
    visited.visits=11;visited.sum=33;visited.example=visited.path;visited.exampleSalt=123;visited.exampleValue=3;
    visited.openingScores[0]=9;
#ifndef OPENING_JOINT
    visited.linkSum[0]=6;visited.linkedVisits[0]=5;visited.linkedProfit[0]=15;
    assert(warm.certificates<cold.certificates);
#endif
    const auto old=visited;
    assert(root()==id && openingTree.nodes.size()==1);
    assert(warm.visits==11 && warm.edges.size()>=oldSize);
    const auto &kept=warm.edges[0];
    assert(kept.path==old.path && kept.visits==11 && kept.sum==33);
    assert(kept.example==old.example && kept.exampleSalt==123 && kept.exampleValue==3 && kept.openingScores[0]==9);
#ifndef OPENING_JOINT
    assert(kept.linkSum[0]==6 && kept.linkedVisits[0]==5 && kept.linkedProfit[0]==15);
    assert(warm.certificates>=cold.certificates && warm.certificatesReady);
#endif
    for (const auto &edge:cold.edges) {
      auto match=std::find_if(warm.edges.begin(),warm.edges.end(),[&](const auto &e){return e.path==edge.path;});
      assert(match!=warm.edges.end());
#ifndef OPENING_JOINT
      assert(!edge.certified || match->certified);
#endif
    }
    for (const auto &edge:warm.edges)
      assert(std::count_if(warm.edges.begin(),warm.edges.end(),[&](const auto &e){return e.path==edge.path;})==1);
    const int before=nodes;
    assert(root()==id && nodes==before);
  }
  // A candidate added on promotion has no evidence until a simulation returns.
  // Leave a positive but unspendable remainder, so the real entry point must
  // reroot and choose its one-step fallback with zero completed simulations.
  openingTree={};openingCache={};
  openingTree.seed=state.seed;openingTree.perspective=state.actor;
  auto &unvisited=openingTree.nodes[root()];
  openingCache.diceStarted=true;openingCache.actor=state.actor;
  openingCache.round=state.round;openingCache.turn=state.turn;openingCache.difficulty=1;
  openingCache.spent=std::nextafter(5000.,0.);
#ifndef OPENING_JOINT
  openingCache.mainStartKnown=true;openingCache.mainStart=mainActionSignature(state,state.actor);
  for(auto &edge:unvisited.edges)if(!openingAllowed(unvisited,edge)) {
    edge.visits=1;unvisited.visits++; // observations from before certification
  }
  assert(unvisited.visits>0);
#endif
  const auto chosen=openingSearch(state,1,nodes);
  assert(openingTrace.simulations==0 && openingTrace.chosen>=0);
  const auto &selected=unvisited.edges[openingTrace.chosen];
  assert(selected.visits==0 && selected.path.front()==chosen);
  assert(openingCache.actions.size()==1 && openingCache.cursor==1);
  const auto canonical=sampleHidden(state,0);
  const double bestValue=value(advance(canonical,chosen),state.actor);
  for (const auto &edge:unvisited.edges) {
#ifndef OPENING_JOINT
    if(!openingAllowed(unvisited,edge))continue;
#endif
    assert(value(advance(canonical,edge.path.front()),state.actor)<=bestValue);
  }
}
