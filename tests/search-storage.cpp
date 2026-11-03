#define main white_castle_cli_main
#include "../native/white_castle.cpp"
#undef main
#include <cassert>
#include <limits>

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
  std::cout << "Piece storage bounds/copies and reusable full-key set match\n";
}
