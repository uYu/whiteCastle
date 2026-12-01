// Offline outcome Q, compiled with the official move generator and the frozen weights.
State matchPublicState(const State &source) {
  State state = source;
  state.rng = state.seed = 1;
  for (int tier = 0; tier < 2; ++tier)
    std::fill(state.decks[tier].begin(), state.decks[tier].end(), state.rooms[tier == 0 ? 0 : 3]);
  return state;
}

MatchVector matchBoard(const State &state) {
  const PublicFeatureFacts facts(state);
  const PublicFeatureEncoder encoded(state, state.actor, facts);
  MatchVector result = matchBias;
  for (size_t i = 0; i < encoded.x.size(); ++i) {
    if (!encoded.x[i]) continue;
    for (size_t h = 0; h < result.size(); ++h)
      result[h] += double(encoded.x[i]) * matchBoardWeights[i][h];
  }
  return result;
}

void matchAdd(MatchVector &value, int row) {
  if (!row) return;
  for (size_t h = 0; h < value.size(); ++h) value[h] += matchTokens[row][h];
}

void matchMove(MatchVector &value, const Action &action, size_t position) {
  if (action.t < 0 || action.t >= 15) { invalid = true; return; }
  matchAdd(value, matchTypes[action.t]);
  uint64_t key = action.t;
  for (int x : {action.a, action.b, action.c, action.d}) {
    // Out-of-vocabulary choices still contribute the known action-type token.
    if (x < 0 || x > 255) return;
    key = key * 256 + unsigned(x);
  }
  const auto ids = matchActionIds(key);
  matchAdd(value, ids.move);
  matchAdd(value, ids.positions[std::min<size_t>(position, 7)]);
}

double matchValue(MatchVector value, size_t length) {
  matchAdd(value, matchLengths[std::min<size_t>(length, 8)]);
  double logit = matchIntercept;
  for (size_t h = 0; h < value.size(); ++h) logit += matchHead[h] * std::tanh(value[h]);
  return std::tanh(logit);
}

void matchFixedPath(const State &root) {
  const int n = get();
  if (n < 1 || n > 2048 || ri + 5*n != ilen) { invalid = true; return; }
  auto hidden = matchBoard(matchPublicState(root));
  for (int i = 0; i < n; ++i) {
    const Action action{get(), get(), get(), get(), get()};
    matchMove(hidden, action, i);
  }
  put(1); put(matchValue(hidden, size_t(n)));
}

struct MatchChoice {
  vector<Action> path;
  int boundary = 0, outcome = 0;
  double q = 0;
  double rank() const { return outcome ? double(outcome) : q; }
};

// Each root keeps its own resumable DFS. A slice returns after *one completed
// chain*, so an expensive placement cannot consume all subsequent comparisons.
// A shuffled order changes only which unexplored branches meet the deadline.
struct MatchFrame {
  State state;
  vector<Action> choices;
  size_t next = 0;
  MatchVector hidden;
};
struct MatchCursor {
  vector<MatchFrame> frames;
  vector<Action> path;
  bool covered = false;
  uint32_t rng;
};

enum class MatchStep { Leaf, Exhausted, Deadline };
MatchStep matchNext(MatchCursor &cursor, const State &root, double deadline,
                    MatchChoice &result, int &transitions) {
  while (!cursor.frames.empty()) {
    if (wc_now() >= deadline) return MatchStep::Deadline;
    auto &frame = cursor.frames.back();
    if (frame.next == frame.choices.size()) { cursor.frames.pop_back(); continue; }
    const Action action = frame.choices[frame.next++];
    cursor.path.resize(cursor.frames.size() - 1);
    auto hidden = frame.hidden;
    matchMove(hidden, action, cursor.path.size());
    cursor.path.push_back(action);
    State next = advance(frame.state, action);
    ++transitions;
    const bool reveal = dmcReveal(frame.state, next);
    if (reveal || dmcBoundary(next, root)) {
      result.q = matchValue(hidden, cursor.path.size());
      result.outcome = !reveal && next.phase == Over
        ? (jaipurTerminalWinner(next) == root.actor ? 1 : -1) : 0;
      result.boundary = reveal ? 2 : 1;
      result.path = cursor.path;
      return wc_now() < deadline ? MatchStep::Leaf : MatchStep::Deadline;
    }
    auto choices = legal(next);
    if (invalid || choices.empty()) { invalid = true; return MatchStep::Exhausted; }
    for (size_t j = choices.size(); j > 1; --j)
      std::swap(choices[j-1], choices[dmcRandom(cursor.rng) % j]);
    cursor.frames.push_back({std::move(next), std::move(choices), 0, hidden});
  }
  return MatchStep::Exhausted;
}

void matchDecision(const State &source) {
  const double started = wc_now();
  const int remainingMs = get();
  const uint32_t salt = uint32_t(get());
  if (ri != ilen || remainingMs < 0 || remainingMs > 5000 || source.phase == Over) {
    invalid = true; return;
  }
  const auto root = matchPublicState(source);
  const auto roots = legal(root);
  if (roots.empty()) { invalid = true; return; }
  const auto board = matchBoard(root);
  MatchChoice best;
  int reason = 0, covered = 0, chains = 0, transitions = 0;
  if (remainingMs && roots.size() > 1) {
    vector<MatchCursor> cursors;
    cursors.reserve(roots.size());
    for (size_t i = 0; i < roots.size(); ++i) {
      uint32_t rng = 0x9e3779b9u * uint32_t(i + 1) ^ salt;
      MatchCursor cursor{{}, {}, false, rng ? rng : 1u};
      cursor.frames.push_back({root, {roots[i]}, 0, board});
      cursors.push_back(std::move(cursor));
    }
    // The caller owns the full dice-action clock. Reserve some of *this same*
    // balance only when the current best chain will require a post-reveal decision.
    const double deadline = started + remainingMs;
    const double reserve = std::min(600.0, remainingMs * .12);
    bool done = false;
    while (!done) {
      bool anyLive = false;
      for (auto &cursor : cursors) {
        if (cursor.frames.empty()) continue;
        anyLive = true;
        const bool hold = best.boundary == 2 && covered == int(roots.size());
        MatchChoice next;
        const auto step = matchNext(cursor, root, deadline - (hold ? reserve : 0), next, transitions);
        if (invalid) return;
        if (step == MatchStep::Deadline) { reason = hold ? 5 : 0; done = true; break; }
        if (step == MatchStep::Exhausted) continue;
        if (!cursor.covered) { cursor.covered = true; ++covered; }
        ++chains;
        if (best.path.empty() || next.rank() > best.rank() ||
            (next.outcome == 1 && best.outcome != 1 && next.rank() == best.rank()))
          best = std::move(next);
        // +1 is the absolute upper bound. Complete the first root coverage pass.
        if (best.outcome == 1 && covered == int(roots.size())) { reason = 2; done = true; break; }
      }
      if (!anyLive) { reason = 1; done = true; }
    }
  } else {
    reason = roots.size() == 1 ? 3 : 4;
  }
  if (best.path.empty()) {
    best.path = {roots.front()};
    auto hidden = board;
    matchMove(hidden, best.path.front(), 0);
    best.q = matchValue(hidden, 1);
  }
  put(1); put(roots.size()); put(covered); put(chains); put(transitions);
  put(wc_now() - started); put(reason); put(best.boundary); put(best.outcome); put(best.q);
  put(best.path.size());
  for (const auto &action : best.path) writeAction(action);
}
