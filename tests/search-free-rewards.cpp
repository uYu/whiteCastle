#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include <cassert>
#include <limits>

int main() {
  int checks = 0;
  auto check = [&](vector<Effect> rewards, bool pruned, int kind = Group,
                   std::array<int, 6> resources = {}) {
    effects = std::move(rewards);
    State s;
    s.phase = Resolve;
    s.turn = 1;
    s.players[0].res = resources;
    auto reward = make(kind);
    for (int i = 0; i < int(effects.size()); i++)
      reward.kids.push_back(i);
    s.pending = {reward, make(Resource, 1)};
    auto expected = legal(s);
    assert(std::find(expected.begin(), expected.end(), Action{StopA}) != expected.end());
    if (pruned)
      expected.erase(std::remove(expected.begin(), expected.end(), Action{StopA}),
                     expected.end());
    assert(useful(s) == expected); // Every other legal action, including trades, survives.
    assert(freeRewardStopDominated(s) == pruned);
    s.phase = Turn;
    assert(!freeRewardStopDominated(s));
    ++checks;
  };
  for (int kind : {Group, Choice}) {
    check({make(Gain, 4, 1), make(Gain, 2, 1), make(Gain, 1, 1)}, true,
          kind, {0, 5, 3, 9, 1, 2}); // Archived step 89, including available trades.
    check({}, false, kind);
    check({make(Gain, 0, 0)}, false, kind);
    check({make(Gain, 0, 1), make(Gain, 1, -1)}, kind == Choice, kind);
    check({make(Gain, 0, 1), make(Pay, 4, 1)}, true, kind);
    check({make(Gain, 0, 1), make(Courtier)}, true, kind);
    check({make(Gain, 0, 1), make(Actor, 1)}, kind == Choice, kind);
    check({make(Gain, 0, 1), make(Group)}, true, kind);
    for (int resource = 0; resource < 6; resource++) {
      const int cap = resource == 4 ? 5 : resource < 3 ? 7 : std::numeric_limits<int>::max();
      std::array<int, 6> res{};
      res[resource] = cap - 2;
      check({make(Gain, resource, 1), make(Gain, resource, 1)}, true, kind, res);
      res[resource]++;
      check({make(Gain, resource, 1), make(Gain, resource, 1)}, kind == Choice, kind, res);
      res[resource]++;
      check({make(Gain, resource, 1)}, false, kind, res);
      check({make(Gain, resource, std::numeric_limits<int>::max()),
             make(Gain, resource, std::numeric_limits<int>::max())}, false, kind, res);
    }
  }
  State s;
  s.phase = Resolve; s.turn = 1; s.pending = {make(Resource, 3)};
  s.players[0].res = {7, 6, 7, 0, 0, 0};
  assert((searchActions(s) == vector<Action>{{ResourceA, 1}}));
  assert(legal(s).size() == 4); // Human may still choose any resource or stop.
  s.players[0].res[1] = 7;
  assert((searchActions(s) == vector<Action>{{StopA}}));
  s.turn = 0; s.players[0].start = 0;
  assert(legal(s).size() == 3); // Setup prohibits skipping; do not empty its actions.
  assert(searchActions(s) == legal(s));
  s.turn = 1;
  for (Effect e : {make(Influence, 2), make(Overflow, 2), make(Pay, 4, 1)}) {
    s.pending = {e};
    assert(searchActions(s) == legal(s));
  }
  effects = {make(Gain, 5, 1)};
  auto zeroCost = make(Pay, 3, 0); zeroCost.kids = {0};
  s.pending = {zeroCost};
  assert((searchActions(s) == vector<Action>{{PayA}}));
  // A free gain in a mixed group is collected before its optional payment.
  effects = {make(Gain, 5, 2), make(Pay, 4, 1), make(Gain, 1, 2)};
  effects[1].kids = {2};
  auto mixed = make(Group); mixed.kids = {0, 1};
  s.players[0].res = {}; s.pending = {mixed, make(Resource, 1)};
  const auto mixedActions = searchActions(s);
  assert(std::find(mixedActions.begin(), mixedActions.end(), Action{StopA}) == mixedActions.end());
  auto collected = advance(s, {ChooseA, 0});
  assert(collected.players[0].res[5] == 2 && collected.pending[0].k == Pay);
  assert(searchActions(collected) == legal(collected));
  auto declined = advance(collected, {StopA});
  assert(declined.players[0].res[5] == 2 && declined.players[0].res[4] == 0);
  assert(declined.pending[0].k == Resource && declined.turn == s.turn);
  effects = {make(Gain, 0, 1), make(Gain, 1, 1)};
  auto choice = make(Choice); choice.kids = {0, 1};
  s.players[0].res = {7, 6, 0, 0, 0, 0}; s.pending = {choice};
  assert((searchActions(s) == vector<Action>{{ChooseA, 1}}));
  assert(!invalid);
  std::cout << checks << " reward-group cases plus resource/cost/overflow/influence boundaries passed\n";
}
