// Offline only. C++ advances the replay and verifies the archived component
// scores. The estimator is never passed a label, list of future moves or seed.
#define main whiteCastleProtocolMain
#include "../native/white_castle.cpp"
#undef main
#include "castle-manual-value.hpp"
#ifdef WC_COMPARE_TREE
#include "castle-tree-value.hpp"
#endif
#include <stdexcept>

static void require(bool test, const char *what) {
  if (!test) throw std::runtime_error(what);
}

static void report(const State &s) {
  const auto terms = castle_manual::explain(s, 0);
  const double margin = terms.sum();
  require(std::isfinite(margin) && margin == -castle_manual::estimate(s, 1), "Seat sign");
  State altered = s;
  altered.rng ^= 0x5f7311u;
  altered.seed ^= 0x25b370u;
  for (auto &deck : altered.decks) std::reverse(deck.begin(), deck.end());
  require(margin == castle_manual::estimate(altered, 0), "Hidden information");
  std::swap(altered.players[0], altered.players[1]);
  altered.actor = 1 - altered.actor;
  for (auto &seat : altered.order) seat = 1 - seat;
  for (auto &seat : altered.favors) if (seat >= 0) seat = 1 - seat;
  for (int c = 0; c < 3; ++c) std::swap(altered.occupied[8+c], altered.occupied[11+c]);
  require(margin == -castle_manual::estimate(altered, 0), "Swap asymmetry");
  std::cout << s.actor << ' ' << positionValue(s, 0) << ' ' << margin << ' '
            << terms.secured << ' ' << terms.tempo << ' ' << terms.stock << ' '
            << terms.development << ' ' << terms.engine << ' ' << terms.initiative;
#ifdef WC_COMPARE_TREE
  std::cout << ' ' << castle_tree::estimate(s, 0);
#endif
  std::cout << '\n';
}

int main() {
  std::cout << std::setprecision(17);
  int game = 0;
  try {
    while (std::cin >> ilen) {
      ++game;
      require(ilen > 0 && ilen <= CAP, "Invalid replay length");
      for (int i = 0; i < ilen; ++i) require(bool(std::cin >> input[i]), "Truncated replay");
      ri = wi = 0;
      invalid = record = false;
      events.clear();
      int version = get();
      require(version == 1 || version == 2, "ABI");
      readGlobals();
      State s = readState();
      if (version == 2) {
        s.confirmRewardsAfterStep = get();
        s.confirmRewardsMask = get();
      }
      require(!invalid && check(s), "Invalid opening");
      const int actions = count(10000), starts = ri + 5 * actions;
      require(starts + 18 + 14 == ilen, "Replay shape");
      int completed = 0;
      for (int step = 0; step < actions; ++step) {
        if (s.phase == Turn && (s.round - 1) * 6 + s.turn == completed) {
          require(completed < 18 && input[starts + completed] == step, "Die boundary");
          report(s);
          ++completed;
        }
        Action a{get(), get(), get(), get(), get()};
        auto moves = legal(s);
        require(!invalid && std::find(moves.begin(), moves.end(), a) != moves.end(), "Illegal action");
        s = advance(std::move(s), a);
      }
      require(!invalid && s.phase == Over && completed == 18, "Incomplete game");
      ri += completed;
      for (int seat : {0, 1}) {
        for (int v : score(s, seat)) require(v == get(), "Score mismatch");
        require(castle_manual::estimate(s, seat) == total(s, seat) - total(s, 1-seat),
                "Terminal estimate");
      }
      require(!invalid && ri == ilen, "Trailing input");
    }
    require(game > 0 && std::cin.eof(), "Bad stream");
  } catch (const std::exception &e) {
    std::cerr << "Replay " << game << ": " << e.what() << '\n';
    return 1;
  }
}
