// Native replay and inference use exactly the production rules.
#define main whiteCastleProtocolMain
#include "../native/white_castle.cpp"
#undef main
#include "castle-tree-features.hpp"
#include <fstream>
#include <stdexcept>
#include <string>
#ifdef WC_TREE_MODEL
#include "castle-tree-value.hpp"
#endif

static void require(bool ok, const char *why) {
  if (!ok) throw std::runtime_error(why);
}
static State initialState() {
  record = invalid = false;
  events.clear();
  ri = wi = 0;
  int version = get();
  require(version == 1 || version == 2, "Unsupported ABI");
  readGlobals();
  auto s = readState();
  if (version == 2) {
    s.confirmRewardsAfterStep = get();
    s.confirmRewardsMask = get();
  }
  require(!invalid && check(s), "Invalid initial state");
  return s;
}

static vector<double> extract(const State &s, vector<std::string> *names) {
  vector<double> x;
  x.reserve(160);
  castle_tree::features(s, [&](const char *name, double v) {
    if (names) names->emplace_back(name);
    require(std::isfinite(v), "Non-finite feature");
    x.push_back(v);
  });
  return x;
}

int main(int argc, char **argv) {
#ifdef WC_TREE_MODEL
  if (argc == 2 && std::string(argv[1]) == "--predict") {
    require((std::cin >> ilen) && ilen > 0 && ilen <= CAP, "Bad state length");
    for (int i = 0; i < ilen; ++i)
      require(bool(std::cin >> input[i]), "Incomplete state");
    const auto s = initialState();
    require(ri == ilen && (s.phase == Turn || s.phase == Over), "Expected die start or terminal");
    const double baseline = s.phase == Over ? total(s, 0) - total(s, 1) : positionValue(s, 0);
    const double prediction = castle_tree::estimate(s, 0);
    std::cout << std::setprecision(17) << baseline << ' ' << prediction << '\n';
    return 0;
  }
#endif
  if (argc != 4) {
    std::cerr << "Usage: castle-tree-data INPUT.bin OUTPUT.bin SCHEMA.txt\n";
    return 2;
  }
  std::ifstream stream(argv[1], std::ios::binary);
  std::ofstream out(argv[2], std::ios::binary), schema(argv[3]);
  require(stream && out && schema, "Could not open data streams");
  size_t games = 0, steps = 0;
  vector<std::string> names;
  try {
    while (stream.peek() != std::char_traits<char>::eof()) {
      double length = 0;
      stream.read(reinterpret_cast<char *>(&length), sizeof(length));
      require(stream && length >= 1 && length <= CAP && std::floor(length) == length, "Invalid input length");
      ilen = int(length);
      stream.read(reinterpret_cast<char *>(input), sizeof(double) * ilen);
      require(bool(stream), "Truncated input");
      State s = initialState();
      const int actions = count(10000);
      require(ri + actions * 5 + 18 + 14 == ilen, "Bad action count");
      const int expected = ri + actions * 5;
      int completed = 0;
      for (int step = 0; step < actions; ++step) {
        // A trade can leave the actor in Turn. Sample only the first decision.
        if (s.phase == Turn && (s.round - 1) * 6 + s.turn == completed) {
          require(completed < 18 && input[expected + completed] == step, "Wrong die boundary");
          auto x = extract(s, names.empty() ? &names : nullptr);
          require(x.size() == names.size() && x.at(0) == completed + 1 &&
                  x.at(1) == positionValue(s, 0) && x.at(2) == total(s, 0) - total(s, 1),
                  "Unexpected feature layout");
          if (games == 0 && completed == 0) {
            for (const auto &name : names) schema << name << '\n';
          }
          if (games % 100 == 0 || games < 5) {
            auto hidden = s;
            hidden.rng ^= 0x91238a1bu;
            hidden.seed ^= 0x93824247u;
            for (auto &deck : hidden.decks) std::reverse(deck.begin(), deck.end());
            require(x == extract(hidden, nullptr), "Feature depends on hidden state");
            auto swapped = s;
            std::swap(swapped.players[0], swapped.players[1]);
            swapped.actor = 1 - s.actor;
            for (int &p : swapped.order) p = 1 - p;
            for (int &p : swapped.favors) if (p >= 0) p = 1 - p;
            for (int c = 0; c < 3; ++c) std::swap(swapped.occupied[8+c], swapped.occupied[11+c]);
            auto opposite = extract(swapped, nullptr);
            for (size_t k = 0; k < x.size(); ++k)
              require(opposite[k] == (k ? -x[k] : x[k]), "Feature is not seat-symmetric");
          }
#ifdef WC_TREE_MODEL
          double predicted = castle_tree::estimate(s, 0);
          require(castle_tree::estimate(s, 1) == -predicted, "Seat prediction mismatch");
          out.write(reinterpret_cast<const char *>(&predicted), sizeof(double));
#else
          out.write(reinterpret_cast<const char *>(x.data()), sizeof(double) * x.size());
#endif
          ++completed;
        }
        const Action action{get(), get(), get(), get(), get()};
        const auto options = legal(s);
        require(!invalid && std::find(options.begin(), options.end(), action) != options.end(),
                "Illegal replay action");
        s = advance(std::move(s), action);
        ++steps;
      }
      require(!invalid && s.phase == Over && completed == 18, "Unfinished replay");
      ri += completed;
      for (int seat : {0, 1}) {
        for (int points : score(s, seat)) require(points == get(), "Archived score mismatch");
#ifdef WC_TREE_MODEL
        require(castle_tree::estimate(s, seat) == total(s, seat) - total(s, 1-seat),
                "Terminal estimation must be exact");
#endif
      }
      require(!invalid && ri == ilen && out.good(), "Replay protocol mismatch");
      ++games;
    }
    require(games > 0, "No completed games");
  } catch (const std::exception &e) {
    std::cerr << "Game #" << games + 1 << " after " << steps << " transitions: " << e.what() << '\n';
    return 1;
  }
  std::cout << games << " games, " << steps << " legal transitions, "
            << games * 18 << " turn starts, " << names.size() << " features\n";
}
