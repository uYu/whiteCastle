import assert from 'node:assert/strict';

// Applied only to the experimental die engine. The frozen opening, rules,
// time budgets, first-action pass and paired terminal comparison stay intact.
export function applyRouteCoverage(source) {
  let code = source;
  function edit(anchor, replacement) {
    assert.equal(code.split(anchor).length, 2, 'Unexpected route-search anchor ' + anchor);
    code = code.replace(anchor, () => replacement);
  }

  // Carry forward only deployments made in the observable prefix. The step
  // that reveals a card can itself promote a piece. Its successors cannot be
  // credited before the reveal. Chain identity is independent of seat or die.
  edit('  vector<Action> path{};\n};\nstruct SearchBudget {', `  vector<Action> path{};
  unsigned route = 0;
};
unsigned routeStep(const Action &a) {
  switch (a.t) {
    case GateA: case ClimbA: return 1;
    case WarriorA: return 2;
    case GardenA: return 4;
    default: return 0;
  }
}
struct SearchBudget {`);
  const root = '    beam.push_back({std::move(n), a, v, {a}});';
  edit(root, root + `
    if (scoring) beam.back().route = routeStep(a);`);
  const child = '        children.push_back({std::move(next), node.root, v, std::move(path)});';
  edit(child, child + `
        if (scoring) {
          const bool visible = node.s.rng == start.rng &&
              node.s.decks[0].size() == start.decks[0].size() &&
              node.s.decks[1].size() == start.decks[1].size();
          children.back().route = node.route | (visible ? routeStep(a) : 0u);
        }`);

  // Preserve every distinct first action first. The best representative of
  // any missing deployment pattern can then compete for a spare continuation.
  const rr = '  // Round-robin extra continuations across roots. A root with few rivals may';
  edit(rr, `  if (scoring && int(result.size()) < count) {
    unsigned represented = 0;
    for (const auto &n : result) represented |= 1u << n.route;
    for (auto &n : finished) {
      if (int(result.size()) >= count) break;
      if (n.path.empty() || (represented & (1u << n.route))) continue;
      if (!seen.insert(chainKey(n.s, n.root))) continue;
      represented |= 1u << n.route;
      result.push_back(std::move(n));
    }
  }
` + rr);

  // Existing spare-chain slots are filled in merit order. Preserve the
  // strongest alternative, then diversify across routes and actual landings
  // before falling back to the other paths. No new trials or score bonuses.
  edit(`  vector<Action> visited;
  for (bool diverse:{true,false}) for (const auto &e:extras) {
    if (trials.size()>=first+room) break;
    if (e.plan->path.empty()) continue;
    if (diverse && std::find(visited.begin(),visited.end(),e.spot)!=visited.end()) continue;
    const size_t prev=trials.size();
    admit(*e.plan,e.salt);
    if (trials.size()>prev) visited.push_back(e.spot);
  }`, `  vector<Action> visited;
  unsigned represented = 0;
  for (const auto &t : trials) represented |= 1u << t.plan.route;
  for (int pass : {0,1,2}) for (const auto &e : extras) {
    if (trials.size() >= first + room) break;
    if (e.plan->path.empty()) continue;
    const unsigned group = 1u << e.plan->route;
    if (!pass && !visited.empty() && (represented & group)) continue;
    if (pass < 2 && std::find(visited.begin(), visited.end(), e.spot) != visited.end()) continue;
    const size_t prev = trials.size();
    admit(*e.plan, e.salt);
    if (trials.size() > prev) {
      visited.push_back(e.spot);
      represented |= group;
    }
  }`);

  // Fresh paired samples decide which challengers survive. The incumbent
  // and strongest outside challenger are preserved. The existing uncertainty
  // gate applies equally to all deployment groups, including no deployment.
  edit(`  vector<Action> visited;
  for (bool diverse:{true,false}) for (auto &e:outside) {
    if (list.size()>=slots+3 || e.upper < -2.) break;
    if (e.id==incumbent) continue;
    const Action a=landing(trials[e.id].plan);
    if (diverse && std::find(visited.begin(),visited.end(),a)!=visited.end()) continue;
    list.push_back(e);
    visited.push_back(a);
    e.id=incumbent;
  }`, `  vector<Action> visited;
  unsigned represented = 0;
  for (const auto &c : choices) represented |= 1u << trials[c.id].plan.route;
  for (int pass : {0,1,2}) for (auto &e : outside) {
    if (list.size() >= slots + 3 || e.upper < -2.) break;
    if (e.id == incumbent) continue;
    const auto &plan = trials[e.id].plan;
    const unsigned group = 1u << plan.route;
    if (!pass && !visited.empty() && (represented & group)) continue;
    const Action a = landing(plan);
    if (pass < 2 && std::find(visited.begin(), visited.end(), a) != visited.end()) continue;
    list.push_back(e);
    visited.push_back(a);
    represented |= group;
    e.id = incumbent;
  }`);
  return code;
}
