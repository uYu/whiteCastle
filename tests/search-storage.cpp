#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include <cassert>
#include <limits>

static void checkSinglePlan() {
  State start;
  start.phase = Resolve;
  start.round = 3;
  start.turn = 5;
  start.order = {1, 0};
  start.players[0].turns = 2;
  start.players[1].turns = 3;
  start.pending = {make(Resource, 3), make(EndTurn)};
  for (const int width : {1, 16, 24, 48}) {
    for (int amount : {0, 2, 6}) {
      start.players[0].res = {amount, amount, amount, 0, 0, 0};
      int nodes = 0;
      SearchBudget budget{nodes, 2200, wc_now() + 5000};
      const auto plans = planTurn(start, width, 1, budget);
      assert(!budget.exhausted() && plans.size() == 1);
      const auto &plan = plans.front();
      assert(plan.path.size() == 3 && plan.path.front() == plan.root);
      State replay = start;
      for (const auto &action : plan.path) {
        const auto choices = legal(replay);
        assert(std::find(choices.begin(), choices.end(), action) != choices.end());
        replay = advance(std::move(replay), action);
      }
      assert(replay.phase == Over && positionHash(replay) == positionHash(plan.s));
      assert(plan.v == positionValue(replay, start.actor));
      // All three terminal allocations tie at zero stock. A stable ranking
      // takes the first generated action when the chain ends immediately.
      if (amount == 0) {
        State tie = start;
        tie.pending.front().a = 1;
        const auto tied = planTurn(tie, width, 1, budget);
        assert(tied.front().path == vector<Action>({{ResourceA, 0}}));
      }
    }
  }
  assert(!invalid);
}

int main() {
  PieceList<int, 5> pieces;
  for (int i = 0; i < 5; i++)
    pieces.push_back(i);
  auto copied = pieces;
  copied[2] = 99;
  assert(pieces[2] == 2 && copied[2] == 99);
  pieces.push_back(5);
  assert(invalid && pieces.size() == 5);
  invalid = false;
  pieces = vector<int>{4, 3, 2, 1, 0};
  assert(!invalid && pieces.size() == 5 && pieces[4] == 0);
  pieces = vector<int>{0, 1, 2, 3, 4, 5};
  assert(invalid);
  invalid = false;

  SearchKeySet keys;
  for (int round = 0; round < 4; round++) {
    keys.clear();
    std::unordered_set<uint64_t> reference;
    auto checkKey = [&](uint64_t key) {
      assert(keys.insert(key) == reference.insert(key).second);
    };
    checkKey(0);
    checkKey(std::numeric_limits<uint64_t>::max());
    for (uint64_t i = 0; i < 2000; i++) {
      // Deliberately collide in the initial slot, grow beyond initial capacity,
      // and distinguish keys with identical low 32 bits.
      checkKey((i << 32) | i);
      checkKey(i << 32);
    }
    for (uint64_t i = 0; i < 2000; i++) {
      checkKey((i << 32) | i);
      checkKey(i << 32);
    }
  }
  checkSinglePlan();
  std::cout << "Piece storage, key reuse, single-plan paths and stable ties passed\n";
}
