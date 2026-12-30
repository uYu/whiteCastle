// Inspect the proposal phase at fixed work on real decision boundaries.
// CORE_FILE selects one of the frozen C++ search builds.
#define main whiteCastleProtocolMain
#include CORE_FILE
#undef main
#include <cassert>

int main() {
  int id, ply;
  while (std::cin >> id >> ply >> ilen) {
    assert(ilen > 0 && ilen <= CAP);
    for (int j=0;j<ilen;j++) if (!(std::cin >> input[j])) return 2;
    invalid = record = false;
    events.clear();
    ri = wi = 0;
    int version = get();
    assert(version == 1 || version == 2);
    readGlobals();
    State s = readState();
    if (version == 2) {
      s.confirmRewardsAfterStep = get();
      s.confirmRewardsMask = get();
    }
    assert(!invalid && ri == ilen && check(s) && s.phase == Turn);
    const auto roots = legal(s);
    const int n = int(roots.size());
    vector<bool> seen(n);
    int nodes = 0;
    for (int world=0;world<3;world++) {
      const uint32_t salt = world == 0 ? 0 : uint32_t(world) * 0x85ebca6bu;
      SearchBudget b{nodes,nodes + std::max(20000,n*1200),1e100};
      vector<Node> scoring;
      auto plans = planTurn(sampleHidden(s,salt),128,std::max(24,n+8),b,&scoring);
      for (const auto &node : plans) {
        if (!turnDone(node.s,s)) continue;
        auto it = std::find(roots.begin(),roots.end(),node.root);
        assert(it != roots.end());
        seen[it-roots.begin()] = true;
      }
      assert(!invalid);
    }
    std::cout << id << ' ' << ply << ' ' << n << ' ' << nodes;
    for (int i=0;i<n;i++) if (!seen[i]) std::cout << ' ' << i;
    std::cout << '\n';
  }
  return std::cin.eof() ? 0 : 2;
}
