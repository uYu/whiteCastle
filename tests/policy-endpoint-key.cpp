// Native exact-key unit checks against the actual generated C++ policy core.
// c++ -std=c++20 -O0 '-DWC_POLICY_SOURCE="/absolute/policy-source.cpp"' \
//   tests/policy-endpoint-key.cpp -o /tmp/policy-endpoint-key && /tmp/policy-endpoint-key
#include <cassert>
#ifndef WC_POLICY_SOURCE
#error Define WC_POLICY_SOURCE to a generated endpoint-dedup policy-source.cpp
#endif
#define main whitecastle_cli_main
#include WC_POLICY_SOURCE
#undef main

int main() {
  static_assert(POLICY_DEDUP_DETERMINISTIC_ENDPOINTS);
  State base;
  base.seed=71;base.rng=37;base.round=2;base.phase=Turn;base.actor=1;base.turn=3;base.clock=4;
  base.order={0,1};base.draft={1};base.starts={2,3};base.rooms={1,2,3,4,5};
  base.decks[0]={4,5};base.decks[1]={6,7};base.favors={-1,0,1};base.used={0,2};
  base.bridges[0].push_back({2,0,1,42});base.occupied[0]={4,2,3,11};
  base.pending.push_back({Group,1,2,3,{4,5}});
  for (auto &p:base.players) {
    p.res={1,2,3,4,5,6};p.influence=2;p.arrival=3;p.card=4;p.start=5;p.turns=1;
    p.court.push_back({1,2});p.garden.push_back(3);p.warrior.push_back(2);p.lantern={8,9};
  }
  const Action root{PlaceA,1,0,2,0};
  auto makeCandidate=[&](const State &s,int boundary=1){return PolicyCandidate{s,{root},root,0,boundary};};
  const auto reference=policyFinishedEndpointKey(makeCandidate(base));
  assert(!reference.data.empty());assert(reference.same(reference));
  auto different=[&](auto mutate) {
    auto changed=base;mutate(changed);
    const auto key=policyFinishedEndpointKey(makeCandidate(changed));
    assert(!reference.same(key));
  };
  different([](State &s){s.round++;});different([](State &s){s.phase=Resolve;});
  different([](State &s){s.actor=0;});different([](State &s){s.turn++;});different([](State &s){s.clock++;});
  different([](State &s){s.order={1,0};});different([](State &s){s.draft.push_back(0);});different([](State &s){s.starts[0]++;});
  for (int player=0;player<2;player++) {
    for (int resource=0;resource<6;resource++)different([&](State &s){s.players[player].res[resource]++;});
    different([&](State &s){s.players[player].influence++;});different([&](State &s){s.players[player].arrival++;});
    different([&](State &s){s.players[player].card++;});different([&](State &s){s.players[player].start++;});
    different([&](State &s){s.players[player].turns++;});different([&](State &s){s.players[player].court[0].floor++;});
    different([&](State &s){s.players[player].court[0].room++;});different([&](State &s){s.players[player].court.push_back({2,1});});
    different([&](State &s){s.players[player].garden[0]++;});different([&](State &s){s.players[player].warrior[0]++;});
    different([&](State &s){std::reverse(s.players[player].lantern.begin(),s.players[player].lantern.end());});
  }
  for (int room=0;room<5;room++)different([&](State &s){s.rooms[room]++;});
  different([](State &s){s.decks[0].push_back(6);});different([](State &s){s.decks[1].pop_back();});
  different([](State &s){s.favors[1]++;});different([](State &s){s.bridges[0][0].value++;});
  different([](State &s){s.bridges[0][0].color++;});different([](State &s){s.bridges[0][0].pos++;});
  different([](State &s){s.bridges[0][0].id++;});different([](State &s){s.bridges[1].push_back({1,1,0,0});});
  different([](State &s){s.occupied[0].value++;});different([](State &s){s.occupied[0].color++;});
  different([](State &s){s.occupied[0].pos++;});different([](State &s){s.occupied[0].id++;});
  different([](State &s){s.pending[0].k++;});different([](State &s){s.pending[0].a++;});
  different([](State &s){s.pending[0].b++;});different([](State &s){s.pending[0].ref++;});
  different([](State &s){std::reverse(s.pending[0].kids.begin(),s.pending[0].kids.end());});
  different([](State &s){s.pending.push_back({EndTurn,0,0,0,{}});});different([](State &s){std::reverse(s.used.begin(),s.used.end());});
  // These fields are excluded only under the documented same-call, no-chance
  // precondition. They cannot be used to identify a general reusable State.
  auto metadata=base;metadata.steps+=19;metadata.seed++;metadata.rng++;
  std::reverse(metadata.decks[0].begin(),metadata.decks[0].end());
  assert(reference.same(policyFinishedEndpointKey(makeCandidate(metadata))));
  assert(policyFinishedEndpointKey(makeCandidate(base,0)).data.empty());
  assert(policyFinishedEndpointKey(makeCandidate(base,2)).data.empty());
  auto confirmation=base;confirmation.confirmRewardsAfterStep=0;
  assert(policyFinishedEndpointKey(makeCandidate(confirmation)).data.empty());
  // Deliberately force a 64-bit collision: exact contents must still reject.
  auto collided=reference;collided.data.back()++;assert(!reference.same(collided));
  auto absent=PolicyEndpointKey{};assert(!absent.same(absent));
  std::cout << "policy endpoint exact-key checks passed\n";
}
