#define WC_HYBRID
#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include <cassert>

// Independent traversal: no beam, TT, cutoff or search evaluator.
static int leaves = 0;
static double brute(const State &s, int seat) {
  if (s.phase == Over) {
    ++leaves;
    double diff = total(s, seat) - total(s, 1 - seat);
    return diff == 0 ? (s.order.front() == seat ? .25 : -.25) : diff;
  }
  const bool maximize = seat == s.actor;
  double v = maximize ? -1e50 : 1e50;
  auto options = legal(s);
  assert(!options.empty());
  for (auto a : options) {
    auto next = advance(s, a);
    assert(s.rng == next.rng && s.round == next.round);
    assert(next.phase == Over || s.decks == next.decks);
    auto child = brute(next, seat);
    v = maximize ? std::max(v, child) : std::min(v, child);
  }
  return v;
}

int main() {
  using namespace hybrid;
  State s;
  s.phase = Resolve;
  s.round = 3;
  s.turn = 5;
  s.order = {1, 0};
  s.pending = {make(Resource, 2), make(Actor, 1), make(Resource, 2), make(EndTurn)};
  int nodes = 0, compared = 0;
  SearchBudget budget{nodes, 10000000, wc_now() + 15000};
  for (int seat : {0, 1}) {
    Solver solver{seat};
    for (int stock : {0, 2, 5, 6, 7}) {
      for (int seals : {0, 1, 2}) {
        s.players[0].res = {stock, 2, 5, 4, seals, 1};
        s.players[1].res = {6, stock, 2, 4, 0, 1};
        double expected = brute(s, seat);
        auto answer = solver.visit(s, -inf, inf, budget);
        assert(answer.valid && answer.value == expected && !answer.path.empty());
        auto next = s;
        for (auto a : answer.path) {
          auto choices = legal(next);
          assert(std::find(choices.begin(), choices.end(), a) != choices.end());
          next = advance(std::move(next), a);
        }
        assert(next.actor == 1 && brute(next, seat) == expected);
        int before = nodes;
        assert(solver.visit(s, -inf, inf, budget).value == expected && nodes == before);
        ++compared;
      }
    }
  }
  assert(trace.cuts > 0 && trace.hits >= compared);
  Solver solver{0};
  SearchBudget empty{nodes, nodes, budget.deadline};
  assert(!solver.visit(s, -inf, inf, empty).valid && solver.exact.empty());
  s.decks[0] = {3, 4, 5};
  State hidden = s;
  std::reverse(hidden.decks[0].begin(), hidden.decks[0].end());
  hidden.rng = 195;
  assert(observation(hidden) == observation(s));
  hidden.decks[0][0] = 6;
  assert(observation(hidden) != observation(s));
  s.pending = {make(Resource, 1), make(RefillRoom, 0), make(Resource, 1), make(EndTurn)};
  assert(!solver.visit(s, -inf, inf, budget).valid);
  assert(trace.uncertain > 0);
  Path first{{ResourceA, 0}, {ResourceA, 1}};
  assert(prefix(s, first, budget).size() == 1);
  s.pending.erase(s.pending.begin() + 2);
  auto last = solver.visit(s, -inf, inf, budget);
  assert(last.valid && last.value == brute(s, 0));
  State earlier = s;
  earlier.round = 2;
  assert(!solver.probe(earlier, budget, 100).valid);

  Decision d{0};
  d.visits = 8;
  d.edges = {{{}, 4, 16, 4., true}, {{}, 4, -24, -6., true}};
  assert(d.select(0) == 0 && d.backup(0) == 4);
  assert(d.select(1) == 1 && d.backup(1) == -6);
  Edge chance{};
  chance.update(3, 3, true, true);
  chance.update(9, 9, true, true);
  assert(!chance.solved && chance.estimate == 6);
  assert(!invalid);
  std::cout << "Exhaustive minimax comparisons " << compared << ", cuts " << trace.cuts
            << ", exact hits " << trace.hits << ", public boundary and chance backups passed\n";

  // Check the actual lines selected at the generated proven roots.
  int game;
  while (std::cin >> game >> ilen) {
    assert(ilen > 0 && ilen < CAP);
    for (int i = 0; i < ilen; ++i) std::cin >> input[i];
    ri = 0;
    const int version = get();
    readGlobals();
    auto root = readState();
    if (version == 2) {
      root.confirmRewardsAfterStep = get();
      root.confirmRewardsMask = get();
    }
    assert(!invalid && ri == ilen && check(root));
    leaves = 0;
    auto optimum = brute(root, root.actor);
    auto played = root;
    int length;
    std::cin >> length;
    for (int i = 0; i < length; ++i) {
      Action a;
      std::cin >> a.t >> a.a >> a.b >> a.c >> a.d;
      auto options = legal(played);
      assert(std::find(options.begin(), options.end(), a) != options.end());
      played = advance(std::move(played), a);
    }
    assert(played.phase == Over && result(played, root.actor) == optimum && !invalid);
    std::cout << "Verified root " << game << " at step " << root.steps << ", leaves "
              << leaves << ", margin " << optimum << "\n";
  }
}
