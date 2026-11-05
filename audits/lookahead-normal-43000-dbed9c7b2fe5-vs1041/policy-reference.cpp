#define main whitecastle_cli_main
#include "candidate-source.cpp"
#undef main
#include <cassert>

// Independent, explicitly enumerated two-action reference. It visits every
// returned complete plan and never alpha-beta prunes or recursively searches.
void roundBoundary(State &s, SearchBudget &budget) {
  if (s.phase == Round) {
    s = advance(std::move(s), {NextA});
    budget.nodes++;
  }
}
vector<Node> completePlans(const State &s, SearchBudget &budget) {
  SearchBudget local{budget.nodes, budget.nodes + 2200, budget.deadline};
  auto plans = planTurn(s, 16, 2, local);
  plans.erase(std::remove_if(plans.begin(), plans.end(),
      [&](const auto &p) { return !turnDone(p.s, s); }), plans.end());
  return plans;
}
double exhaustiveTwoActions(State s, int index, SearchBudget &budget) {
  roundBoundary(s, budget);
  if (s.phase == Over) return terminalMargin(s, index);
  auto roots = completePlans(s, budget);
  if (roots.empty()) {
    assert(greedyRollout(s, budget, 16));
    return terminalMargin(s, index);
  }
  const bool rootMax = s.actor == index;
  double result = rootMax ? -1e99 : 1e99;
  for (auto &root : roots) {
    State next = std::move(root.s);
    roundBoundary(next, budget);
    double v;
    if (next.phase == Over) v = terminalMargin(next, index);
    else {
      const bool replyMax = next.actor == index;
      auto replies = completePlans(next, budget);
      if (replies.empty()) {
        assert(greedyRollout(next, budget, 16));
        v = terminalMargin(next, index);
      } else {
        v = replyMax ? -1e99 : 1e99;
        for (auto &reply : replies) {
          State leaf = std::move(reply.s);
          assert(greedyRollout(leaf, budget, 16));
          double score = terminalMargin(leaf, index);
          v = replyMax ? std::max(v, score) : std::min(v, score);
        }
      }
    }
    result = rootMax ? std::max(result, v) : std::min(result, v);
  }
  return result;
}
int main() {
  int length, cases = 0, cuts = 0;
  while (std::cin >> length) {
    assert(length > 0 && length <= CAP);
    for (int i = 0; i < length; i++) std::cin >> input[i];
    invalid = record = false;
    ri = wi = 0; ilen = length;
    int version = get();
    readGlobals();
    State s = readState();
    if (version == 2) {
      s.confirmRewardsAfterStep = get(); s.confirmRewardsMask = get();
    }
    assert(!invalid && check(s) && ri == length);
    s = sampleHidden(s, uint32_t(cases + 1) * 0x85ebca6bu);
    for (int index : {0, 1}) {
      int actualNodes = 0, referenceNodes = 0;
      SearchBudget actual{actualNodes, 1000000000, wc_now() + 30000};
      SearchBudget reference{referenceNodes, 1000000000, wc_now() + 30000};
      State chosen = s;
      policyDiagnostics = {};
      assert(policyLookahead(chosen, actual, 16, 2, index, -1e99, 1e99));
      assert(chosen.phase == Over);
      double expected = exhaustiveTwoActions(s, index, reference);
      assert(terminalMargin(chosen, index) == expected);
      cuts += policyDiagnostics.cuts;
    }
    cases++;
  }
  assert(cases >= 12);
  std::cout << cases * 2 << " alpha-beta / exhaustive values match; "
            << cuts << " verified cutoffs\n";
}
