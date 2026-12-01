// Experimental UCT. Only legal(), advance(), publicHash(), sampleHidden() and
// actual terminal score() are supplied by the C++ core. No evaluator or beam.
#include <unordered_map>

uint32_t uctRandom(uint32_t &rng) {
  rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5;
  return rng;
}
uint32_t uctIndex(uint32_t &rng, uint32_t size) {
  const uint32_t threshold = -size % size;
  uint32_t value;
  do { value = uctRandom(rng); } while (value < threshold);
  return value % size;
}
struct UniformEdge {
  Action action;
  int visits = 0;
  double sum = 0;
  bool chance = false, solved = false;
  double exact = 0;
  vector<std::pair<uint64_t, int>> children;
};
struct UniformNode {
  uint64_t key;
  int actor, phase, visits = 0, leafVisits = 0;
  bool solved = false;
  double exact = 0;
  vector<UniformEdge> edges;
};
struct UniformTrace {
  int root = -1, iterations = 0, rollouts = 0, terminalHits = 0;
  int incomplete = 0, maxDepth = 0, newNodes = 0, reused = 0;
  int cacheHit = 0, fallback = 0, exactStop = 0, planLength = 0;
  int sameActorEdges = 0, opponentEdges = 0, chanceEdges = 0;
  int rolloutSteps = 0, maxRolloutSteps = 0;
  double before = 0, allocated = 0, after = 0, spentBefore = 0;
};
static UniformTrace uniformTrace;
struct UniformTree {
  vector<UniformNode> nodes;
  // Reroot lookup only: statistics are never merged across distinct parents.
  std::unordered_map<uint64_t, int> observed;
  int perspective = 0;
  uint32_t iteration = 0;
  double terminal(const State &s) const {
    return total(s, perspective) - total(s, 1 - perspective);
  }
  int add(const State &s) {
    UniformNode node{};
    node.key = publicHash(s); node.actor = s.actor; node.phase = s.phase;
    auto actions = legal(s);
    uint32_t rng = uint32_t(node.key) ^ uint32_t(node.key >> 32) ^ 0xa511e9b3u;
    if (!rng) rng = 1;
    for (int i = int(actions.size()) - 1; i > 0; --i)
      std::swap(actions[i], actions[uctIndex(rng, i + 1)]);
    for (const auto &action : actions) {
      UniformEdge edge;
      edge.action = action;
      node.edges.push_back(std::move(edge));
    }
    if (s.phase == Over) { node.solved = true; node.exact = terminal(s); }
    int id = int(nodes.size());
    nodes.push_back(std::move(node)); observed.emplace(nodes[id].key, id);
    return id;
  }
  int select(int id) const {
    const auto &node = nodes[id];
    for (int i = 0; i < int(node.edges.size()); i++)
      if (!node.edges[i].visits) return i;
    int best = 0;
    double maximum = -1e99;
    const double sign = node.actor == perspective ? 1 : -1;
    for (int i = 0; i < int(node.edges.size()); i++) {
      const auto &edge = node.edges[i];
      // Fixed global exploration scale, in score points. Registered before
      // evaluation; no resource, profession, route or phase-specific weights.
      double ucb = sign * edge.sum / edge.visits +
          20.0 * std::sqrt(2.0 * std::log(node.visits + 1.0) / edge.visits);
      if (ucb > maximum) { maximum = ucb; best = i; }
    }
    return best;
  }
  int best(int id) const {
    const auto &node = nodes[id];
    int best = 0;
    const double sign = node.actor == perspective ? 1 : -1;
    for (int i = 1; i < int(node.edges.size()); i++) {
      const auto &a = node.edges[i], &b = node.edges[best];
      if (node.solved ? sign * a.exact > sign * b.exact :
          a.visits > b.visits || (a.visits == b.visits && a.visits &&
          sign * a.sum / a.visits > sign * b.sum / b.visits)) best = i;
    }
    return best;
  }
  void solve(int id) {
    auto &node = nodes[id];
    if (node.edges.empty()) return;
    bool all = true;
    double value = -1e99, sign = node.actor == perspective ? 1 : -1;
    for (auto &edge : node.edges) {
      if (!edge.chance && edge.children.size() == 1) {
        const auto &child = nodes[edge.children[0].second];
        if (child.solved) { edge.solved = true; edge.exact = child.exact; }
      }
      all &= edge.solved;
      if (edge.solved) value = std::max(value, sign * edge.exact);
    }
    if (all) { node.solved = true; node.exact = sign * value; }
  }
};
static UniformTree uniformTree;
struct UniformCache {
  uint32_t seed = 0;
  int round = -1, turn = -1, actor = -1, lastStep = -1;
  bool diceStarted = false;
  double spent = 0;
  uint64_t lastKey = 0;
  Action last;
  vector<Action> plan;
  vector<uint64_t> keys;
  size_t cursor = 0;
};
static UniformCache uniformCache;
bool uniformChance(const State &before, const State &after) {
  return before.rng != after.rng || before.decks[0].size() != after.decks[0].size() ||
      before.decks[1].size() != after.decks[1].size();
}
bool uniformDone(const State &s, const State &start) {
  return s.phase == Over || s.phase == Round || s.actor != start.actor ||
      s.turn != start.turn || s.round != start.round ||
      (s.phase == Turn && start.phase == Draft);
}
bool uniformRollout(State &s, double deadline, int &transitions, uint32_t &rng) {
  int steps = 0;
  // No depth cutoff and no partial-state evaluation. Incomplete simulations
  // are discarded; every committed reward comes from an actual terminal.
  while (s.phase != Over) {
    if (wc_now() >= deadline) return false;
    auto actions = legal(s);
    if (actions.empty()) { invalid = true; return false; }
    Action action = actions[uctIndex(rng, uint32_t(actions.size()))];
    s = advance(std::move(s), action); transitions++; steps++;
  }
  uniformTrace.rolloutSteps += steps;
  uniformTrace.maxRolloutSteps = std::max(uniformTrace.maxRolloutSteps, steps);
  return true;
}
Action uniformSearch(const State &source, int totalBudget, int &transitions) {
  const double begin = wc_now();
  uniformTrace = {};
  auto actions = legal(source);
  if (actions.empty()) { invalid = true; return {}; }
  uint64_t key = publicHash(source);
  bool same = uniformCache.seed == source.seed && uniformCache.round == source.round &&
      uniformCache.turn == source.turn && uniformCache.actor == source.actor &&
      source.steps >= uniformCache.lastStep;
  if (source.phase == Turn && !uniformCache.diceStarted) same = false;
  if (!same) {
    uniformTree = UniformTree{}; uniformCache = UniformCache{};
    uniformCache.seed = source.seed; uniformCache.round = source.round;
    uniformCache.turn = source.turn; uniformCache.actor = source.actor;
    uniformTree.perspective = source.actor;
  }
  if (source.phase == Turn) uniformCache.diceStarted = true;
  uniformTrace.spentBefore = uniformCache.spent;
  uniformTrace.before = std::max(0.0, totalBudget - uniformCache.spent);
  auto deliver = [&](const Action &action) {
    uniformCache.spent += wc_now() - begin;
    uniformTrace.after = std::max(0.0, totalBudget - uniformCache.spent);
    uniformCache.lastKey = key; uniformCache.lastStep = source.steps; uniformCache.last = action;
    return action;
  };
  if (same && uniformCache.lastKey == key && uniformCache.lastStep == source.steps) {
    uniformTrace.cacheHit = 1; return deliver(uniformCache.last);
  }
  if (uniformCache.cursor < uniformCache.plan.size() && uniformCache.keys[uniformCache.cursor] == key &&
      std::find(actions.begin(), actions.end(), uniformCache.plan[uniformCache.cursor]) != actions.end()) {
    uniformTrace.cacheHit = 1;
    uniformTrace.planLength = int(uniformCache.plan.size() - uniformCache.cursor);
    return deliver(uniformCache.plan[uniformCache.cursor++]);
  }
  if (actions.size() == 1) { uniformTrace.cacheHit = 2; return deliver(actions[0]); }
  auto found = uniformTree.observed.find(key);
  int root = found == uniformTree.observed.end() ? uniformTree.add(source) : found->second;
  uniformTrace.root = root; uniformTrace.reused = uniformTree.nodes[root].visits;
  // Keep a reserve inside the same macro for an unexpanded continuation or a
  // new public observation. Never issue a fresh budget to a linked choice.
  const double reserve = same ? std::min(100.0, uniformTrace.before * .1) :
      std::min(600.0, uniformTrace.before * .12);
  uniformTrace.allocated = std::max(0.0, uniformTrace.before - reserve);
  const double deadline = begin + uniformTrace.allocated;
  const int initialNodes = int(uniformTree.nodes.size());
  struct Step { int parent, edge, child; };
  while (!uniformTree.nodes[root].solved && wc_now() < deadline) {
    const uint32_t salt = ++uniformTree.iteration * 0x85ebca6bu;
    State state = sampleHidden(source, salt);
    uint32_t rng = salt ^ 0x6d2b79f5u;
    if (!rng) rng = 1;
    int current = root;
    vector<Step> path;
    bool complete = true;
    while (!uniformTree.nodes[current].solved) {
      if (wc_now() >= deadline) { complete = false; break; }
      const int edgeId = uniformTree.select(current);
      Action action = uniformTree.nodes[current].edges[edgeId].action;
      // Capture only chance metadata; avoid copying the state for this test.
      const uint32_t oldRng = state.rng;
      const size_t d0 = state.decks[0].size(), d1 = state.decks[1].size();
      state = advance(std::move(state), action); transitions++;
      bool chance = oldRng != state.rng || d0 != state.decks[0].size() || d1 != state.decks[1].size();
      uniformTree.nodes[current].edges[edgeId].chance |= chance;
      uint64_t nextKey = publicHash(state);
      int child = -1;
      for (const auto &entry : uniformTree.nodes[current].edges[edgeId].children)
        if (entry.first == nextKey) { child = entry.second; break; }
      const bool expanded = child < 0;
      if (expanded) {
        child = uniformTree.add(state);
        uniformTree.nodes[current].edges[edgeId].children.push_back({nextKey, child});
      }
      path.push_back({current, edgeId, child}); current = child;
      if (expanded) break;
    }
    if (!complete) { uniformTrace.incomplete++; break; }
    uniformTrace.maxDepth = std::max(uniformTrace.maxDepth, int(path.size()));
    double outcome;
    if (uniformTree.nodes[current].solved) {
      outcome = uniformTree.nodes[current].exact; uniformTrace.terminalHits++;
    } else {
      if (!uniformRollout(state, deadline, transitions, rng)) { uniformTrace.incomplete++; break; }
      outcome = uniformTree.terminal(state); uniformTrace.rollouts++;
    }
    uniformTrace.iterations++;
    // All W values retain the root player's viewpoint. Selection, rather than
    // every edge, changes sign when the acting player changes.
    uniformTree.nodes[root].visits++;
    uniformTree.nodes[current].leafVisits++;
    for (const auto &step : path) {
      auto &edge = uniformTree.nodes[step.parent].edges[step.edge];
      edge.visits++; edge.sum += outcome;
      uniformTree.nodes[step.child].visits++;
      uniformTrace.sameActorEdges += uniformTree.nodes[step.parent].actor == uniformTree.nodes[step.child].actor;
      uniformTrace.opponentEdges += uniformTree.nodes[step.parent].actor != uniformTree.nodes[step.child].actor;
      uniformTrace.chanceEdges += edge.chance;
    }
    for (auto it = path.rbegin(); it != path.rend(); ++it) uniformTree.solve(it->parent);
  }
  uniformTrace.newNodes = int(uniformTree.nodes.size()) - initialNodes;
  uniformTrace.exactStop = uniformTree.nodes[root].solved;
  uniformCache.plan.clear(); uniformCache.keys.clear(); uniformCache.cursor = 0;
  State expected = sampleHidden(source, 0);
  int planNode = root;
  while (!uniformDone(expected, source)) {
    const auto &node = uniformTree.nodes[planNode];
    // A leaf evaluation visits this position without comparing a continuation.
    if (node.visits == node.leafVisits) break;
    const auto &edge = node.edges[uniformTree.best(planNode)];
    uniformCache.keys.push_back(publicHash(expected)); uniformCache.plan.push_back(edge.action);
    const uint32_t oldRng = expected.rng;
    const size_t d0 = expected.decks[0].size(), d1 = expected.decks[1].size();
    expected = advance(std::move(expected), edge.action); transitions++;
    // Never cache a choice after a sampled reveal, even if that outcome exists
    // in the tree. Actual observations reroot the tree with the remaining time.
    if (expected.rng != oldRng || d0 != expected.decks[0].size() || d1 != expected.decks[1].size()) break;
    uint64_t nextKey = publicHash(expected);
    int child = -1;
    for (const auto &entry : edge.children) if (entry.first == nextKey) { child = entry.second; break; }
    if (child < 0) break;
    planNode = child;
  }
  if (uniformCache.plan.empty()) {
    // Expired / no completed simulation: uniformly choose a legal action,
    // without inspecting a heuristic score or silently granting more time.
    uint32_t rng = uint32_t(key) ^ uint32_t(key >> 32) ^ 0x243f6a88u;
    if (!rng) rng = 1;
    uniformCache.plan.push_back(actions[uctIndex(rng, uint32_t(actions.size()))]);
    uniformCache.keys.push_back(key); uniformTrace.fallback = 1;
  }
  uniformTrace.planLength = int(uniformCache.plan.size()); uniformCache.cursor = 1;
  return deliver(uniformCache.plan[0]);
}
void writeUniformTrace(const Action &action, int transitions, double elapsed) {
  put(2); writeAction(action); put(transitions); put(elapsed);
  put(uniformTrace.before); put(uniformTrace.allocated); put(uniformTrace.after);
  put(uniformTrace.spentBefore); put(uniformCache.spent);
  put(uniformTrace.iterations); put(uniformTrace.rollouts); put(uniformTrace.terminalHits);
  put(uniformTrace.incomplete); put(uniformTrace.maxDepth); put(uniformTrace.newNodes);
  put(uniformTrace.reused); put(uniformTrace.cacheHit); put(uniformTrace.fallback);
  put(uniformTrace.exactStop); put(uniformTrace.planLength);
  put(uniformTrace.sameActorEdges); put(uniformTrace.opponentEdges); put(uniformTrace.chanceEdges);
  put(uniformTrace.rolloutSteps); put(uniformTrace.maxRolloutSteps);
  put(uniformTree.nodes.size());
  if (uniformTrace.root < 0) { put(0); put(0); put(0); return; }
  const auto &root = uniformTree.nodes[uniformTrace.root];
  put(root.visits); put(root.leafVisits); put(root.edges.size());
  for (const auto &edge : root.edges) {
    writeAction(edge.action); put(edge.visits); put(edge.sum);
    put(edge.chance); put(edge.children.size()); put(edge.solved); put(edge.exact);
  }
}
