// Included inside hybrid::Decision. Indices remain stable when a batch adds
// paths, even if several root candidates transpose into the same decision.
struct Reply {
  Action first;
  vector<int> variants{};
};
vector<Reply> replies{};
int nextExpansion = 4, generation = 0;

bool admit(Path p) {
  auto it = std::find_if(replies.begin(), replies.end(),
                         [&](const Reply &r) { return p.front() == r.first; });
  if (it == replies.end()) {
    replies.push_back({p.front()});
    it = replies.end() - 1;
  } else {
    for (int idx : it->variants) if (edges[idx].path == p) return false;
    ++trace.extraChains;
  }
  it->variants.push_back(int(edges.size()));
  edges.push_back({std::move(p)});
  ++trace.edges;
  return true;
}

void expand(const State &s, SearchBudget &budget, int width) {
  if (edges.empty()) {
    auto initial = proposals(s, budget, width, true);
#if WC_HYBRID_REV >= 22
    guide(s, initial, budget);
#endif
    for (auto &p : initial) admit(std::move(p));
    if (useful(s).size() <= 1) nextExpansion = 0;
    ++trace.expanded;
    return;
  }
  if (!nextExpansion || visits < nextExpansion || budget.exhausted()) return;
  // Re-open the beam on a *public* sample. The draw is independent of the
  // trajectory, so equal information sets cannot see different hidden deals.
  ++trace.widenings;
  ++generation;
  nextExpansion = nextExpansion > 100000000 ? 0 : nextExpansion * 4;
  const int scale = std::min(generation, 5);
  State sample = sampleHidden(s, 0x3762dd45u ^ (uint32_t(generation) * 0x9e3779b9u));
  SearchBudget local{budget.nodes,
    budget.nodes + std::min(budget.limit - budget.nodes, 5200 * scale), budget.deadline};
  auto candidates = planTurn(sample, width * (scale + 2), 32 * (scale + 1), local);
  // Alternative sequences reaching the same observation within a first action
  // share a slot. Compare on one deal and stop exactly at the reveal.
  vector<std::string> outcomes;
  auto outcome = [&](const Path &p) {
    State n = sample;
    follow(n, p, budget);
    auto key = observation(n);
    const Action &a = p.front();
    for (int v : {a.t, a.a, a.b, a.c, a.d})
      key.append(reinterpret_cast<const char *>(&v), sizeof v);
    return key;
  };
  for (auto &e : edges) {
    if (budget.exhausted()) return;
    outcomes.push_back(outcome(e.path));
  }
  const int limit = 12 + 20 * scale;
  vector<Path> fresh;
  for (const auto &c : candidates) {
    if (budget.exhausted() || int(outcomes.size()) >= limit) break;
    if (c.path.empty() || !turnDone(c.s, sample)) continue;
    auto p = prefix(sample, c.path, budget);
    auto key = outcome(p);
    if (std::find(outcomes.begin(), outcomes.end(), key) != outcomes.end()) continue;
    outcomes.push_back(std::move(key));
    fresh.push_back(std::move(p));
  }
#if WC_HYBRID_REV >= 22
  guide(s, fresh, budget);
#endif
  for (auto &p : fresh) if (admit(std::move(p))) ++trace.added;
}

int selectReply(int seat) const {
  const int width = std::min(int(replies.size()), 1 + int(std::sqrt(visits)));
  const double sign = actor == seat ? 1. : -1.;
  double high = -inf;
  int selected = 0;
  for (int i = 0; i < width; ++i) {
    const auto &group = replies[i].variants;
    int count = 0;
    double best = -inf;
    bool solved = true;
    for (int j : group) {
      const auto &e = edges[j];
      count += e.visits;
      if (e.visits) best = std::max(best, sign * score(e));
      solved &= e.solved;
    }
    if (!count) return group.front();
    // One exploration bonus per first action, independent of how many
    // equivalent payment/reward permutations were found for it.
    double u = best + (solved ? 0. : 6 * std::sqrt(std::log(visits + 1.) / count));
    if (u <= high) continue;
    high = u;
    double local = -inf;
    const int variants = std::min(int(group.size()), 1 + int(std::sqrt(count)));
    for (int j = 0; j < variants; ++j) {
      const auto &e = edges[group[j]];
      if (!e.visits) { selected = group[j]; break; }
      const double v = sign * score(e) +
        (e.solved ? 0. : 6 * std::sqrt(std::log(count + 1.) / e.visits));
      if (v > local) { local = v; selected = group[j]; }
    }
  }
  return selected;
}
