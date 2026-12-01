// Experimental numeric ABI, separate from production rule/search exports.
// All paths are replayed in canonical independently sampled worlds. The real
// hidden order and real RNG are never used for candidate generation/reference.
struct DiagnosticPath {
  State state;
  vector<Action> path;
  vector<uint64_t> keys;
  int status = 0; // 0 complete/chance-free, 1 illegal, 2 incomplete, 3 reveal/RNG
};
void putPublicHash(const State &s) {
  const uint64_t h = publicHash(s);
  put(uint32_t(h)); put(uint32_t(h >> 32));
}
DiagnosticPath inspectDiagnosticPath(const State &start, const vector<Action> &path,
                                     uint32_t salt) {
  DiagnosticPath result{sampleHidden(start, salt), path, {}, 0};
  bool chanceFree = true;
  for (const auto &a : path) {
    result.keys.push_back(publicHash(result.state));
    const auto actions = legal(result.state);
    if (std::find(actions.begin(), actions.end(), a) == actions.end()) {
      result.status = 1; return result;
    }
    const uint32_t rng = result.state.rng;
    const std::array<size_t, 2> sizes = {result.state.decks[0].size(), result.state.decks[1].size()};
    result.state = advance(std::move(result.state), a);
    chanceFree &= rng == result.state.rng && sizes[0] == result.state.decks[0].size()
                  && sizes[1] == result.state.decks[1].size();
  }
  if (!turnDone(result.state, start)) result.status = 2;
  if (!chanceFree) result.status = 3;
  return result;
}
vector<Action> readDiagnosticPath() {
  const int n = get();
  if (n < 1 || n > 80) { invalid = true; return {}; }
  vector<Action> path;
  for (int i = 0; i < n; ++i) path.push_back({get(), get(), get(), get(), get()});
  return path;
}
void putDiagnosticPath(const State &start, const DiagnosticPath &path, bool features) {
  put(path.status);
  put(turnDone(path.state, start));
  putPublicHash(path.state);
  put(defaultPositionValue(path.state, start.actor));
  put(defaultValue(path.state, start.actor));
  put(neuralPositionValue(path.state, start.actor));
  put(finishedValue(path.state, start.actor, start, false));
  put(path.path.size());
  for (const auto &a : path.path) writeAction(a);
  if (!features) return;
  const PublicFeatureFacts facts(path.state);
  for (int p = 0; p < 2; ++p) {
    for (int v : facts.scores[p]) put(v);
    for (float v : neuralPrediction(PublicFeatureEncoder(path.state, p, facts))) put(v);
    const PublicFeatureEncoder enc(path.state, p, facts);
    int count = 0;
    for (float v : enc.x) count += v != 0;
    put(count);
    for (int i = 0; i < LEARN_D; ++i) if (enc.x[i] != 0) { put(i); put(enc.x[i]); }
  }
}
void runValueDiagnostic(const State &s, int op) {
  const double begin = wc_now();
  put(1); put(LEARN_D); put(LEARN_FEATURE_VERSION); putPublicHash(s);
  if (op == 6) {
    const int width = get(), count = get(), maxNodes = get(), milliseconds = get();
    const uint32_t salt = uint32_t(get());
    if (invalid || width < 1 || width > 512 || count < 1 || count > 256 ||
        maxNodes < 1 || milliseconds < 1 || milliseconds > 10000) { invalid = true; return; }
    int nodes = 0;
    SearchBudget budget{nodes, maxNodes, begin + milliseconds};
    const auto plans = planTurn(sampleHidden(s, salt), width, count, budget);
    put(nodes); put(wc_now() - begin); put(legal(s).size()); put(plans.size());
    for (const auto &plan : plans)
      putDiagnosticPath(s, inspectDiagnosticPath(s, plan.path, salt), false);
  } else if (op == 7) {
    const uint32_t salt = uint32_t(get());
    const auto path = readDiagnosticPath();
    if (invalid) return;
    putDiagnosticPath(s, inspectDiagnosticPath(s, path, salt), true);
  } else {
    const int maxNodes = get(), milliseconds = get(), worlds = get(), width = get(), count = get();
    if (invalid || maxNodes < 1 || milliseconds < 1 || milliseconds > 10000 || worlds < 1 ||
        worlds > 256 || width < 1 || width > 128 || count < 1 || count > 256) { invalid = true; return; }
    vector<DiagnosticPath> paths;
    for (int i = 0; i < count; ++i) {
      auto path = readDiagnosticPath();
      paths.push_back(inspectDiagnosticPath(s, path, 0));
    }
    if (invalid) return;
    int nodes = 0, completed = 0;
    vector<vector<double>> outcomes(count);
    vector<std::array<double,14>> sums(count);
    SearchBudget budget{nodes, maxNodes, begin + milliseconds};
    const bool anyEligible = std::any_of(paths.begin(), paths.end(), [](const auto &path) { return path.status == 0; });
    const bool previous = diagnosticForceDefault;
    diagnosticForceDefault = true;
    for (int world = 0; anyEligible && world < worlds && !budget.exhausted(); ++world) {
      vector<double> batch(count);
      vector<std::array<double,14>> scores(count);
      bool complete = true;
      for (int i = 0; i < count; ++i) {
        if (paths[i].status != 0) continue;
        State n = sampleHidden(s, uint32_t(world + 1) * 0x85ebca6bu);
        for (size_t j = 0; j < paths[i].path.size(); ++j) {
          if (publicHash(n) != paths[i].keys[j]) { paths[i].status = 4; complete = false; break; }
          n = advance(std::move(n), paths[i].path[j]); ++nodes;
        }
        // A reveal path is rejected before this loop; divergence is never
        // repaired by following actions selected under a different public card.
        if (!complete || !turnDone(n, s) || !rollout(n, budget, width)) { complete = false; break; }
        batch[i] = total(n, s.actor) - total(n, 1 - s.actor);
        if (batch[i] == 0) batch[i] = n.order[0] == s.actor ? .25 : -.25;
        for (int p = 0; p < 2; ++p) {
          const auto pieces = score(n, p);
          for (int j = 0; j < 7; ++j) scores[i][p * 7 + j] = pieces[j];
        }
      }
      if (!complete) break;
      for (int i = 0; i < count; ++i) if (paths[i].status == 0) {
        outcomes[i].push_back(batch[i]);
        for (int j = 0; j < 14; ++j) sums[i][j] += scores[i][j];
      }
      ++completed;
    }
    diagnosticForceDefault = previous;
    put(completed); put(nodes); put(wc_now() - begin); put(count);
    for (int i = 0; i < count; ++i) {
      put(paths[i].status); put(outcomes[i].size());
      for (double v : outcomes[i]) put(v);
      for (double sum : sums[i]) put(completed ? sum / completed : 0);
    }
  }
}
