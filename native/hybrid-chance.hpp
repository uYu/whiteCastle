// Included inside Solver. A failed window can only justify a cutoff, never
// an exact root score. Keep the public key and a legal witness, not a deal.
struct Bound {
  double value;
  bool lower;
};
std::unordered_map<std::string, Bound> limits{};

// One automatic room refill is a uniform draw without replacement. Solve
// every possible observed successor in a fresh full window. Any missing
// outcome invalidates this expectation. The returned plan ends at the draw.
Proof expectation(const State &s, const State &observed, const Action &a,
                  SearchBudget &b, int depth) {
  if (s.rng != observed.rng || s.round != observed.round) return {};
  const int deck = s.decks[0].size() != observed.decks[0].size() ? 0 : 1;
  if (s.decks[deck].size() != observed.decks[deck].size()+1 ||
      s.decks[1-deck].size() != observed.decks[1-deck].size()) return {};
  vector<int> options = s.decks[deck];
  std::stable_sort(options.begin(), options.end(),
      [](int l, int r){ return cardHash(l)<cardHash(r); });
  double sum = 0;
  for (int card : options) {
    if (b.exhausted()) { ++trace.stopped; return {}; }
    State deal = s;
    auto &pile = deal.decks[deck];
    std::iter_swap(pile.begin(),std::find(pile.begin(),pile.end(),card));
    auto next = advance(std::move(deal),a);
    ++b.nodes;
    ++trace.draws;
    auto answer = visit(next,-inf,inf,b,depth+1);
    if (!answer.valid || b.exhausted()) return {};
    sum += answer.value;
  }
  ++trace.expectations;
  return {true,sum/options.size(),{}};
}
