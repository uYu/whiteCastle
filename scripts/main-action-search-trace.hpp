// Included by the isolated diagnostic builder after Trial; normal op3 is unchanged.
void writeAction(const Action &a);
struct MainTracePlan {
  Action root;
  vector<Action> path;
  uint32_t salt = 0;
  double heuristic = 0;
  bool anyMain = false, publicMain = false, terminal = false;
  int retained = -1, firstReveal = -1;
};
struct MainTraceGeneration {
  uint32_t salt = 0;
  int finished = 0, mainFinished = 0, returned = 0, mainReturned = 0;
  vector<std::array<int, 5>> depths;
  vector<MainTracePlan> witnesses, plans;
};
struct MainTraceElimination {
  int world = -1;
  double best = 0, gap = 0;
};
struct MainSearchTrace {
  int kind = 0, numericBest = -1, preferred = -1, guard = 1;
  bool entered = false, alreadyMain = false, baselineKnown = false;
  bool diceSearch = false, exactTerminal = false;
  MainActionSignature baseline{};
  vector<MainTraceGeneration> generations;
  vector<Trial> trials;
  vector<size_t> active;
  vector<MainTraceElimination> eliminated;
  vector<std::pair<double, size_t>> sweeps;
};
static MainSearchTrace mainTrace;
bool tracePathHasMain(const vector<Action> &path) {
  return std::any_of(path.begin(), path.end(), [](const Action &a) {
    return a.t == GardenA || a.t == WarriorA || a.t == GateA || a.t == ClimbA;
  });
}
MainTracePlan tracePlan(const Node &n, uint32_t salt) {
  return {n.root, n.path, salt, n.v, tracePathHasMain(n.path), false,
          n.s.phase == Over, -1, -1};
}
void traceGenerationBegin(const State &) {
  if (!mainTraceEnabled || !mainTraceGeneration) return;
  mainTrace.generations.push_back({});
  mainTrace.generations.back().salt = mainTraceSalt;
}
void traceGenerationDepth(int depth, const vector<Node> &children,
                          const vector<Node> &kept) {
  if (!mainTraceEnabled || !mainTraceGeneration) return;
  auto countMain = [](const vector<Node> &ns) {
    return int(std::count_if(ns.begin(), ns.end(), [](const Node &n) {
      return tracePathHasMain(n.path);
    }));
  };
  // Moved children have empty paths; add kept nodes back to obtain the
  // pre-retention count. No legal transition, rank or clock call is added.
  int remaining = int(std::count_if(children.begin(), children.end(),
      [](const Node &n) { return !n.path.empty(); }));
  int keptMain = countMain(kept);
  mainTrace.generations.back().depths.push_back(
      {depth, remaining + int(kept.size()), countMain(children) + keptMain,
       int(kept.size()), keptMain});
}
void traceGenerationFinished(const vector<Node> &finished) {
  if (!mainTraceEnabled || !mainTraceGeneration) return;
  auto &g = mainTrace.generations.back();
  g.finished = int(finished.size());
  // Preserve the highest-static-score main witness per first action.
  // These are witnesses, not an exhaustive public-prefix count.
  for (const auto &n : finished) {
    if (!tracePathHasMain(n.path)) continue;
    g.mainFinished++;
    if (std::none_of(g.witnesses.begin(), g.witnesses.end(),
        [&](const auto &w) { return w.root == n.root; }))
      g.witnesses.push_back(tracePlan(n, g.salt));
  }
}
void traceGenerationReturned(const vector<Node> &plans) {
  if (!mainTraceEnabled || !mainTraceGeneration) return;
  auto &g = mainTrace.generations.back();
  for (const auto &n : plans) {
    g.plans.push_back(tracePlan(n, g.salt));
    g.returned++;
    g.mainReturned += tracePathHasMain(n.path);
  }
}
void finishMainTrace(const State &s, const vector<Trial> &trials,
                     const vector<size_t> &active, size_t preferred) {
  if (!mainTraceEnabled) return;
  mainTrace.kind = 5;
  mainTrace.preferred = int(preferred);
  mainTrace.trials = trials;
  mainTrace.active = active;
  mainTrace.baselineKnown = cached.mainStartKnown;
  mainTrace.baseline = cached.mainStart;
  mainTrace.alreadyMain = cached.mainStartKnown &&
      completedMainAction(cached.mainStart, s, s.actor);
  auto classify = [&](MainTracePlan &p) {
    p.publicMain = mainTrace.alreadyMain;
    State expected = sampleHidden(s, p.salt);
    bool known = true;
    for (size_t j = 0; j < p.path.size(); j++) {
      const uint32_t rng = expected.rng;
      const std::array<size_t, 2> sizes{expected.decks[0].size(), expected.decks[1].size()};
      expected = advance(std::move(expected), p.path[j]);
      observePublicMainAction(mainTrace.baseline, expected, s.actor, rng,
                             sizes, known, p.publicMain);
      if (!known && p.firstReveal < 0) p.firstReveal = int(j);
    }
    for (size_t i = 0; i < trials.size(); i++)
      if (trials[i].salt == p.salt && trials[i].plan.path == p.path) {
        p.retained = int(i); break;
      }
  };
  // Run only AFTER the original cached.spent accounting and final selection.
  // This reconstructs metadata; it cannot consume the search's allowance.
  for (auto &g : mainTrace.generations) {
    for (auto &p : g.witnesses) classify(p);
    for (auto &p : g.plans) classify(p);
  }
  if (!mainTrace.entered) { mainTrace.guard = 1; return; }
  const size_t best = size_t(mainTrace.numericBest);
  const size_t samples = trials[best].outcomes.size();
  if (!samples) { mainTrace.guard = 2; return; }
  for (size_t i : active)
    if (trials[i].outcomes.size() != samples) { mainTrace.guard = 3; return; }
  vector<MainActionOption> options;
  for (const auto &t : trials)
    options.push_back({t.rank(), t.mainAction, t.plan.s.phase == Over});
  for (double margin : {0., .25, .5, 1., 2., 5., 10.})
    mainTrace.sweeps.push_back({margin, preferMainAction(options, active, best, margin)});
  if (std::any_of(active.begin(), active.end(), [&](size_t i) { return options[i].terminal; }))
    mainTrace.guard = 4;
  else if (options[best].mainAction) mainTrace.guard = 5;
  else if (std::none_of(active.begin(), active.end(), [&](size_t i) { return options[i].mainAction; }))
    mainTrace.guard = 6;
  else mainTrace.guard = preferred == best ? 7 : 8;
}
void writeMainSearchTrace() {
  put(1); put(mainTrace.kind); put(mainTrace.entered);
  put(mainTrace.numericBest); put(mainTrace.preferred); put(mainTrace.guard);
  put(mainTrace.alreadyMain); put(mainTrace.baselineKnown);
  put(mainTrace.diceSearch); put(mainTrace.exactTerminal);
  for (int n : mainTrace.baseline) put(n);
  auto path = [](const vector<Action> &actions) {
    put(actions.size()); for (const auto &a : actions) writeAction(a);
  };
  auto plan = [&](const MainTracePlan &p) {
    writeAction(p.root); put(p.heuristic); put(p.anyMain); put(p.publicMain);
    put(p.terminal); put(p.retained); put(p.firstReveal); path(p.path);
  };
  put(mainTrace.generations.size());
  for (const auto &g : mainTrace.generations) {
    put(g.salt); put(g.finished); put(g.mainFinished); put(g.returned); put(g.mainReturned);
    put(g.depths.size()); for (const auto &d : g.depths) for (int n : d) put(n);
    put(g.witnesses.size()); for (const auto &p : g.witnesses) plan(p);
    put(g.plans.size()); for (const auto &p : g.plans) plan(p);
  }
  put(mainTrace.trials.size());
  for (size_t i = 0; i < mainTrace.trials.size(); i++) {
    const auto &t = mainTrace.trials[i];
    put(std::find(mainTrace.active.begin(), mainTrace.active.end(), i) != mainTrace.active.end());
    put(t.mainAction); put(tracePathHasMain(t.plan.path)); put(t.plan.s.phase == Over);
    put(t.outcomes.size()); put(t.sum); put(t.rank()); put(t.plan.v); put(t.salt);
    const auto &el = mainTrace.eliminated[i]; put(el.world); put(el.best); put(el.gap);
    writeAction(t.plan.root); path(t.plan.path);
  }
  put(mainTrace.sweeps.size());
  for (const auto &[margin, selected] : mainTrace.sweeps) { put(margin); put(selected); }
}
