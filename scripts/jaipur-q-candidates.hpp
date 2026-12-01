// Diagnostic proposals for Q(s,a). All states and transitions are from the C++ core.
void jaipurQFeatures(const State &s) {
  const PublicFeatureFacts facts(s);
  put(1); put(LEARN_D); put(LEARN_FEATURE_VERSION);
  for (int player = 0; player < 2; ++player) {
    for (int x : facts.scores[player]) put(x);
    const PublicFeatureEncoder encoded(s, player, facts);
    int count = std::count_if(encoded.x.begin(), encoded.x.end(), [](float x) { return x != 0; });
    put(count);
    for (int i = 0; i < LEARN_D; ++i) {
      if (encoded.x[i] != 0) { put(i); put(encoded.x[i]); }
    }
  }
}

// Call only after C++ EndTurn has committed the third round's final order.
int jaipurTerminalWinner(const State &state) {
  if (state.phase != Over) { invalid = true; return -1; }
  const double margin = total(state, 0) - total(state, 1);
  return margin > 0 ? 0 : margin < 0 ? 1 : state.order[0];
}

void jaipurQPlans(const State &root) {
  if (root.phase != Turn) { invalid = true; return; }
  const auto roots = legal(root);
  // First cover each legal placement/exchange, then sample up to three
  // distinct continuations per root. These fixed proposals are for offline ranking.
  constexpr unsigned variants = 3;
  put(2); // Candidate wire version, including exact winner for solved chains.
  put(roots.size());
  for (unsigned i = 0; i < roots.size(); ++i) {
    vector<vector<Action>> seen;
    const int countAt = wi;
    put(0);
    for (unsigned variant = 0; variant < variants; ++variant) {
      State s = root;
      Action action = roots[i];
      vector<Action> path;
      uint32_t rng = 0x9e3779b9u * (i + 1);
      bool firstBranch = true, reveal = false;
      while (true) {
        path.push_back(action);
        auto next = advance(s, action);
        reveal = dmcReveal(s, next);
        s = std::move(next);
        if (invalid) return;
        if (reveal || dmcBoundary(s, root)) break;
        const auto choices = legal(s);
        if (choices.empty() || path.size() >= 2048) { invalid = true; return; }
        unsigned pick = dmcRandom(rng);
        if (choices.size() > 1 && firstBranch) {
          pick = (pick % choices.size() + variant) % choices.size();
          rng ^= 0x85ebca6bu * variant;
          firstBranch = false;
        }
        action = choices[pick % choices.size()];
      }
      if (std::find(seen.begin(), seen.end(), path) != seen.end()) continue;
      seen.push_back(path);
      put(reveal);
      const bool terminal = !reveal && s.phase == Over;
      put(terminal);
      if (terminal) {
        put(total(s, root.actor) - total(s, 1 - root.actor));
        put(jaipurTerminalWinner(s) == root.actor ? 1 : -1);
      }
      put(path.size());
      for (const auto &step : path) writeAction(step);
    }
    if (invalid) return;
    output[countAt] = seen.size();
  }
}
