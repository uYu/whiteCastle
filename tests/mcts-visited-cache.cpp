#include <cassert>

#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main

static double decisionClock();
#define wc_now decisionClock
#ifdef TEST_MACRO_MCTS
#include "../scripts/macro-mcts.hpp"
#else
#include "../scripts/uct-uniform.hpp"
#endif
#undef wc_now

static double nowMs, firstSimulationCost, tickMs;
static double decisionClock() {
  if (firstSimulationCost && uniformTrace.iterations == 1) {
    nowMs += firstSimulationCost;
    firstSimulationCost = 0;
  }
  nowMs += tickMs;
  return nowMs;
}

int main() {
  // The root has multiple legal actions and every action leads to another
  // genuine choice. Its first rollout visits that child without trying an edge.
  effects = {make(Gain, 5, 1), make(Gain, 5, 8)};
  cards = {{1, 0, {0, 1}}};
  State start;
  start.phase = Resolve;
  start.round = 3;
  start.turn = 5;
  start.order = {0, 1};
  auto choice = make(Choice);
  choice.kids = {0, 1};
  start.pending = {choice, choice, make(EndTurn)};
  nowMs = wc_now() + 100000;
#ifdef TEST_MACRO_MCTS
  // A reveal between choices ends the first macro path. Exhausting the shared
  // budget makes the next call use its established one-ply fallback.
  start.pending.insert(start.pending.begin() + 1, make(RefillRoom, 0));
  start.decks[0] = {0};
  firstSimulationCost = 5000;
#else
  firstSimulationCost = 4400;
#endif
  int transitions = 0;
  const auto first = uniformSearch(start, 5000, transitions);
  assert(uniformTrace.iterations == 1 && uniformTrace.planLength == 1);
  const State after = advance(start, first);
  const auto childId = uniformTree.observed.at(publicHash(after));
  const auto &child = uniformTree.nodes[childId];
  assert(child.visits == 1 && child.leafVisits == 1 && child.edges.size() > 1);
  assert(std::all_of(child.edges.begin(), child.edges.end(),
                     [](const auto &edge) { return edge.visits == 0; }));
  const auto second = uniformSearch(after, 5000, transitions);
  assert(uniformTrace.root == childId && uniformTrace.cacheHit == 0);
  assert((second == Action{ChooseA, 1}));
#ifdef TEST_MACRO_MCTS
  assert(uniformTrace.before == 0 && uniformTrace.iterations == 0);
  assert(uniformTrace.fallback == 1);

  // With a reserve left, give this same promoted leaf normal root proposals
  // and search them. Keep the visit that was already backed up at the leaf.
  uniformTree = {};
  uniformCache = {};
  firstSimulationCost = 4400;
  const auto repeated = uniformSearch(start, 5000, transitions);
  assert(repeated == first && uniformTrace.iterations == 1);
  tickMs = 0.1;
  const auto searched = uniformSearch(after, 5000, transitions);
  assert(searched == second && uniformTrace.before == 600);
  assert(uniformTrace.reused == 1 && legacyMctsTrace.rootPlans > 0);
  assert(uniformTrace.iterations > 0 && !uniformTrace.fallback);
#else
  assert(uniformTrace.before == 600 && uniformTrace.exactStop == 1);
  assert(uniformTrace.iterations > 0 && uniformTrace.fallback == 0);
#endif
  assert(!invalid);
}
