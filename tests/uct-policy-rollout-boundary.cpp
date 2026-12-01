#include <cassert>
#define main whiteCastleProtocolMain
#include UCT_SOURCE
#undef main
int main() {
  State before;
  before.phase = Resolve; before.round = 1; before.turn = 0; before.actor = 0;
  before.pending = {{Resource, 2}};
  State after = before;
  after.phase = Turn;
  assert(!uniformDone(after, before));
  assert(policyTurnDone(after, before)); // setup rewards cannot absorb dice turn
  before.pending.push_back({EndTurn});
  assert(!policyTurnDone(after, before)); // no false setup boundary during dice rewards
  after.actor = 1;
  assert(policyTurnDone(after, before));
}
