// Used only after UCT expansion. The tree's legal edges, selection, backups,
// solver and final move extraction remain byte-for-byte the uniform version.
static bool rolloutGuidedEnabled = false;
static int rolloutConfiguredMode = -1;
struct PolicyRolloutTrace {
  int decisions = 0, candidates = 0, proposalTransitions = 0;
  int executedTransitions = 0, forced = 0, biasedChoices = 0;
  double logitRangeSum = 0, maxLogitRange = 0;
};
static PolicyRolloutTrace policyRolloutTrace;

bool guidedTerminalRollout(State &state, double deadline, int &transitions, uint32_t &rng) {
  int steps = 0;
  while (state.phase != Over) {
    if (wc_now() >= deadline) return false;
    const auto roots = legal(state);
    if (roots.empty()) { invalid = true; return false; }
    if (roots.size() == 1) {
      state = advance(std::move(state), roots[0]); transitions++; steps++;
      policyRolloutTrace.executedTransitions++; policyRolloutTrace.forced++;
      continue;
    }
    // Four IID proposals, with replacement. No evaluator, beam, resource
    // weights, endpoint ranking, root pruning or hidden endpoint features.
    // This count limits the rollout proposal distribution, never UCT search.
    std::array<vector<Action>, 4> proposals;
    for (auto &path : proposals) {
      State proposed = state;
      while (true) {
        if (wc_now() >= deadline) return false;
        auto actions = legal(proposed);
        if (actions.empty()) { invalid = true; return false; }
        const Action action = actions[uctIndex(rng, uint32_t(actions.size()))];
        path.push_back(action);
        const uint32_t previousRng = proposed.rng;
        const size_t d0 = proposed.decks[0].size(), d1 = proposed.decks[1].size();
        proposed = advance(std::move(proposed), action); transitions++;
        policyRolloutTrace.proposalTransitions++;
        const bool chance = previousRng != proposed.rng || d0 != proposed.decks[0].size() ||
            d1 != proposed.decks[1].size();
        if (chance || policyTurnDone(proposed, state)) break;
      }
    }
    if (wc_now() >= deadline) return false;
    // Use exactly the archived model's public-state and whole-prefix encoders.
    // Never pass any proposal endpoint or its sampled revealed card to it.
    const PublicFeatureFacts facts(state);
    const auto hidden = policyStateHidden(PublicFeatureEncoder(state, state.actor, facts));
    std::array<double, 4> logits{}, weights{};
    double maximum = -1e99, minimum = 1e99, normalizer = 0;
    for (int i = 0; i < 4; i++) {
      logits[i] = policyLogit(hidden, PolicyActionFeatures(proposals[i]));
      if (!std::isfinite(logits[i])) { invalid = true; return false; }
      maximum = std::max(maximum, logits[i]); minimum = std::min(minimum, logits[i]);
    }
    // Frozen original temperature 1. No selection parameter tuning this batch.
    for (int i = 0; i < 4; i++) normalizer += weights[i] = std::exp(logits[i] - maximum);
    const double unit = double(uctRandom(rng)) / 4294967296.0;
    double cumulative = 0;
    int chosen = 3;
    for (int i = 0; i < 4; i++) {
      cumulative += weights[i] / normalizer;
      if (unit < cumulative) { chosen = i; break; }
    }
    policyRolloutTrace.decisions++; policyRolloutTrace.candidates += 4;
    policyRolloutTrace.biasedChoices += chosen != int(unit * 4);
    policyRolloutTrace.logitRangeSum += maximum - minimum;
    policyRolloutTrace.maxLogitRange = std::max(policyRolloutTrace.maxLogitRange, maximum - minimum);
    for (const auto &action : proposals[chosen]) {
      if (wc_now() >= deadline) return false;
      state = advance(std::move(state), action); transitions++; steps++;
      policyRolloutTrace.executedTransitions++;
    }
  }
  uniformTrace.rolloutSteps += steps;
  uniformTrace.maxRolloutSteps = std::max(uniformTrace.maxRolloutSteps, steps);
  return true;
}
void writePolicyRolloutTrace() {
  put(rolloutGuidedEnabled);
  put(policyRolloutTrace.decisions); put(policyRolloutTrace.candidates);
  put(policyRolloutTrace.proposalTransitions); put(policyRolloutTrace.executedTransitions);
  put(policyRolloutTrace.forced); put(policyRolloutTrace.biasedChoices);
  put(policyRolloutTrace.logitRangeSum); put(policyRolloutTrace.maxLogitRange);
}
