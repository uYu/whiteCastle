#ifndef WC_TEST_CORE
#define WC_TEST_CORE "../native/white_castle.cpp"
#endif
#define main white_castle_cli_main
#include WC_TEST_CORE
#undef main
#include <cassert>

// Both dice can only reach the well. The same placement can collect supplies
// or score immediately, so the extra candidate slot has a measurable purpose.
enum class Rewards { SealOnly, StockOnly, StockAndPoints };

static State wellChoices(int actor, Rewards rewards) {
  effects = {make(Gain, 4, 1), make(Gain, 2, 5), make(Gain, 1, 5),
             make(Gain, 5, 3)};
  Effect choice = make(Choice);
  choice.kids = {1, 2};
  if (rewards == Rewards::StockAndPoints) choice.kids.push_back(3);
  effects.push_back(choice);
  well = rewards == Rewards::SealOnly ? vector<int>{} : vector<int>{4};
  cards = {{1, 0, {}}};

  State s;
  s.phase = Turn;
  s.turn = 2;
  s.actor = actor;
  s.order = {actor, 1 - actor};
  s.bridges[0].push_back({1, 0, 2, 0});
  s.bridges[1].push_back({1, 1, 2, 1});
  return s;
}

static void verifyPath(const State &start, const Node &plan) {
  State replay = start;
  assert(!plan.path.empty() && plan.path.front() == plan.root);
  for (const Action &action : plan.path) {
    const auto actions = legal(replay);
    assert(std::find(actions.begin(), actions.end(), action) != actions.end());
    replay = advance(std::move(replay), action);
  }
  assert(turnDone(replay, start));
  assert(positionHash(replay) == positionHash(plan.s));
}

static void checkCandidates(int actor, Rewards rewards) {
  const State start = wellChoices(actor, rewards);
  const auto roots = legal(start);
  assert(roots.size() == 2);
  int nodes = 0;
  SearchBudget budget{nodes, 50000, wc_now() + 5000};
  vector<Node> scoring;
  const auto ordinary = planTurn(start, 128, 2, budget, &scoring);
  assert(!budget.exhausted());
  assert(ordinary.size() == roots.size());
  assert(scoring.size() == (rewards == Rewards::StockAndPoints ? roots.size() : 0u));

  for (const auto &root : roots) {
    const auto sameRoot = [&](const Node &plan) { return plan.root == root; };
    const auto stock = std::find_if(ordinary.begin(), ordinary.end(), sameRoot);
    assert(stock != ordinary.end());
    verifyPath(start, *stock);
    if (rewards == Rewards::SealOnly) continue;
    assert(stock->s.players[actor].res[2] == 5);
    if (rewards == Rewards::StockOnly) continue;
    const auto realized = std::find_if(scoring.begin(), scoring.end(), sameRoot);
    assert(realized != scoring.end());
    verifyPath(start, *realized);
    assert(realized->s.players[actor].res[5] == 3);
    assert(stock->path != realized->path);
    assert(stock->v > realized->v);
    assert(total(stock->s, actor) < total(realized->s, actor));
  }
}

int main() {
  for (int actor : {0, 1}) {
    checkCandidates(actor, Rewards::StockAndPoints);
    checkCandidates(actor, Rewards::StockOnly);
    checkCandidates(actor, Rewards::SealOnly);
  }
  assert(!invalid);
  std::cout << "Same-root stock and scoring paths, both actors and no-gain controls passed.\n";
}
