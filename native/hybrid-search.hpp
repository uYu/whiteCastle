// Compile with WC_HYBRID. All rule transitions, proposals and scoring come
// from white_castle.cpp. Scratch data lives for just one decision.
#pragma once
#include <string>
#include <unordered_map>

namespace hybrid {
using Path = vector<Action>;
struct Trace {
  int states = 0, edges = 0, simulations = 0, depth = 0, expanded = 0;
  int reused = 0, opponents = 0, incomplete = 0;
  int proofs = 0, cuts = 0, hits = 0, uncertain = 0, stopped = 0;
  int provenRoot = 0, provenArms = 0, reveals = 0;
  double proofMs = 0;
#if WC_HYBRID_REV >= 21
  int widenings = 0, added = 0, extraChains = 0, chanceSamples = 0;
  int draws = 0, expectations = 0, bounds = 0, guided = 0, reordered = 0;
#endif
};
static Trace trace;
void writeTrace() {
  put(4);
  put(trace.states); put(trace.edges); put(trace.simulations); put(trace.depth);
  put(trace.expanded); put(trace.reused); put(trace.opponents); put(trace.incomplete);
#if WC_HYBRID_REV >= 21
  put(0x48594232); put(WC_HYBRID_REV);
  put(trace.widenings); put(trace.added); put(trace.extraChains); put(trace.chanceSamples);
  put(trace.draws); put(trace.expectations); put(trace.bounds); put(trace.guided); put(trace.reordered);
#endif
  put(0x48594231); // HYB1
  put(trace.proofs); put(trace.cuts); put(trace.hits); put(trace.uncertain);
  put(trace.stopped); put(trace.provenRoot); put(trace.provenArms);
  put(trace.reveals); put(trace.proofMs);
}

double result(const State &s, int seat) {
  int margin = total(s, seat) - total(s, 1 - seat);
  return margin ? margin : (s.order[0] == seat ? .25 : -.25);
}
bool reveal(const State &s, const State &n) {
  // Refilling a room in the transition directly to Over changes neither
  // initiative nor any component of score(). A roll is never exempt.
  return s.rng != n.rng || s.round != n.round ||
      (n.phase != Over && (s.decks[0].size() != n.decks[0].size() ||
                           s.decks[1].size() != n.decks[1].size()));
}

// Full equality after hashing, also for the proof table. Pool indices are
// stable within one ABI call. Include the remaining card multisets, never
// the referee's private ordering or RNG. Frame every variable-length list.
std::string observation(const State &s) {
  std::string key;
  key.reserve(256);
  auto add = [&](int value) {
    uint32_t v = static_cast<uint32_t>(value);
    while (v >= 128) { key.push_back(char((v & 127) | 128)); v >>= 7; }
    key.push_back(char(v));
  };
  auto list = [&](const auto &xs) {
    add(int(xs.size()));
    for (int x : xs) add(x);
  };
  auto die = [&](const Die &d) {
    add(d.value); add(d.color); add(d.pos); add(d.id);
  };
  add(s.phase); add(s.round); add(s.turn); add(s.actor); add(s.clock);
  add(s.confirmRewardsMask); add(s.confirmRewardsAfterStep);
  // The step counter affects rules only until the confirmation boundary.
  if (s.confirmRewardsAfterStep >= 0)
    add(std::min(s.steps, s.confirmRewardsAfterStep));
  list(s.order); list(s.draft); list(s.starts);
  for (const auto &p : s.players) {
    list(p.res); add(p.influence); add(p.arrival); add(p.turns);
    add(p.card); add(p.start); add(int(p.court.size()));
    for (auto c : p.court) { add(c.floor); add(c.room); }
    list(p.garden); list(p.warrior); list(p.lantern);
  }
  list(s.rooms); list(s.favors);
  for (auto deck : s.decks) { std::sort(deck.begin(), deck.end()); list(deck); }
  for (const auto &b : s.bridges) {
    add(int(b.size()));
    for (auto d : b) die(d);
  }
  for (auto d : s.occupied) die(d);
  add(int(s.pending.size()));
  for (const auto &e : s.pending) {
    add(e.k); add(e.a); add(e.b); add(e.ref); list(e.kids);
  }
  list(s.used);
  return key;
}

struct Proof {
  bool valid = false;
  double value = 0;
  Path path{}; // Principal variation, up to the next decision by another player.
};
constexpr double inf = 1e50;
struct Solver {
  int seat;
  std::unordered_map<std::string, Proof> exact{};
#if WC_HYBRID_REV >= 22
#include "hybrid-chance.hpp"
#endif
  // Fail-soft alpha-beta. A cutoff is only a bound for the caller. Cache
  // strictly interior values only. A full-window success is a proof.
  Proof visit(const State &s, double alpha, double beta, SearchBudget &b, int depth = 0) {
    if (s.phase == Over) return {true, result(s, seat)};
    if (depth >= 160 || b.exhausted()) { ++trace.stopped; return {}; }
    auto key = observation(s);
    auto hit = exact.find(key);
    if (hit != exact.end()) { ++trace.hits; return hit->second; }
#if WC_HYBRID_REV >= 22
    auto bound = limits.find(key);
    if (bound != limits.end() && (bound->second.lower
          ? bound->second.value >= beta : bound->second.value <= alpha)) {
      ++trace.bounds;
      return {true,bound->second.value,{}};
    }
#endif
    const double lo = alpha, hi = beta;
    const bool maximize = s.actor == seat;
    Proof best;
    for (const auto &a : legal(s)) {
      if (b.exhausted()) { ++trace.stopped; return {}; }
      auto n = advance(s, a);
      ++b.nodes;
#if WC_HYBRID_REV >= 22
      const bool random = reveal(s,n);
      auto child = random ? expectation(s,n,a,b,depth) : visit(n,alpha,beta,b,depth+1);
      if (random && !child.valid) ++trace.uncertain;
#else
      if (reveal(s, n)) { ++trace.uncertain; return {}; }
      auto child = visit(n, alpha, beta, b, depth + 1);
#endif
      if (!child.valid) return {};
      if (!best.valid || (maximize ? child.value > best.value : child.value < best.value)) {
        best = std::move(child);
        if (turnDone(n, s)) best.path.clear();
        best.path.insert(best.path.begin(), a);
      }
      if (maximize) alpha = std::max(alpha, best.value);
      else beta = std::min(beta, best.value);
      if (alpha >= beta) { ++trace.cuts; break; }
    }
    if (best.valid && best.value > lo && best.value < hi && exact.size() < 24000)
      exact.emplace(std::move(key), best);
#if WC_HYBRID_REV >= 22
    if (best.valid && (best.value <= lo || best.value >= hi) && limits.size() < 16000)
      limits.insert_or_assign(std::move(key), Bound{best.value,best.value >= hi});
#endif
    return best;
  }

  Proof probe(const State &s, SearchBudget &b, double ms) {
    // Before the final round every full line must cross a future dice roll.
    // This rejects a proof attempt only. The tree can keep growing past rolls.
    if (s.round < 3 || ms <= 0 || b.exhausted()) return {};
    double start = wc_now();
    SearchBudget slice{b.nodes, b.limit, std::min(b.deadline, start + ms)};
    auto answer = visit(s, -inf, inf, slice);
    trace.proofMs += wc_now() - start;
    if (answer.valid) ++trace.proofs;
    return answer;
  }
};

// Commit only the portion of a plan that can be chosen before observing
// new information. A reveal in the middle of a chain keeps the same actor.
Path prefix(const State &source, const Path &path, SearchBudget &b) {
  State n = source;
  Path out;
  for (const auto &a : path) {
    auto next = advance(n, a);
    ++b.nodes;
    out.push_back(a);
    if (reveal(n, next) || turnDone(next, source)) break;
    n = std::move(next);
  }
  return out;
}
bool follow(State &n, const Path &path, SearchBudget &b) {
  for (auto a : path) {
    auto child = advance(n, a);
    ++b.nodes;
    const bool changed = reveal(n, child);
    n = std::move(child);
    if (changed) return true;
  }
  return false;
}

// One public decision policy, independent of the particular simulation's
// hidden future. The deal is consumed only when actually following the plan.
vector<Path> proposals(const State &n, SearchBudget &b, int width, bool branch) {
  const auto actions = useful(n);
  if (actions.size() <= 1) return actions.empty() ? vector<Path>{} : vector<Path>{actions};
  auto publicWorld = sampleHidden(n, 0x3762dd45u);
  SearchBudget local{b.nodes, std::min(b.limit, b.nodes + (branch ? 5200 : 2200)), b.deadline};
  auto plans = planTurn(publicWorld, branch ? width * 2 : width, branch ? 12 : 1, local);
  vector<Path> paths;
  for (const auto &p : plans) {
    if (p.path.empty() || !turnDone(p.s, publicWorld)) continue;
    auto path = prefix(publicWorld, p.path, b);
    if (std::find(paths.begin(), paths.end(), path) == paths.end())
      paths.push_back(std::move(path));
  }
  if (paths.empty()) {
    Action first = actions.front();
    double maximum = -inf;
    for (auto a : actions) {
      if (b.exhausted()) break;
      double v = value(advance(publicWorld, a), n.actor);
      ++b.nodes;
      if (v > maximum) { maximum = v; first = a; }
    }
    paths.push_back({first});
  }
  return paths;
}
bool finish(State &s, SearchBudget &b, int width) {
  while (s.phase != Over) {
    if (b.exhausted()) return false;
    auto plans = proposals(s, b, width, false);
    if (plans.empty() || b.exhausted()) return false;
    follow(s, plans.front(), b);
  }
  return !b.exhausted();
}

#if WC_HYBRID_REV >= 22
#include "hybrid-guide.hpp"
#endif

// Statistics of a decision edge. For a random transition average over the
// observations, for a deterministic one use the successor's latest backup.
struct Edge {
  Path path;
  int visits = 0;
  double sum = 0, estimate = 0;
  bool solved = false;
  void update(double terminal, double continuation, bool chance, bool proof) {
    ++visits;
    sum += terminal;
    if (chance) estimate += (continuation - estimate) / visits;
    else estimate = continuation;
    solved = proof && !chance;
  }
};
struct Decision {
  int actor;
  vector<Edge> edges{};
  int visits = 0;
  double sum = 0;
#if WC_HYBRID_REV >= 22
  int retryAt = 0;
#else
  bool tried = false;
#endif
  Proof proof{};

  // Shrink sparsely visited children's estimates toward this node's observed
  // value. A proven deterministic edge needs no prior or exploration bonus.
  double score(const Edge &e) const {
    if (e.solved || !visits) return e.estimate;
    return (e.visits * e.estimate + 3 * sum / visits) / (e.visits + 3);
  }
  double backup(int seat) const {
    const bool maximize = actor == seat;
    double best = maximize ? -inf : inf;
    for (const auto &e : edges) if (e.visits)
      best = maximize ? std::max(best, score(e)) : std::min(best, score(e));
    return best;
  }
#if WC_HYBRID_REV >= 21
#include "hybrid-replies.hpp"
#endif
  int select(int seat) const {
#if WC_HYBRID_REV >= 21
    return selectReply(seat);
#else
    // Widen by visits, exploring high-ranked complete replies first.
    const int width = std::min(int(edges.size()), 1 + int(std::sqrt(visits)));
    int best = 0;
    double high = -inf;
    for (int i = 0; i < width; ++i) {
      const auto &e = edges[i];
      if (!e.visits) return i;
      const double bonus = e.solved ? 0 : 6 * std::sqrt(std::log(visits + 1.) / e.visits);
      const double v = (actor == seat ? score(e) : -score(e)) + bonus;
      if (v > high) { high = v; best = i; }
    }
    return best;
#endif
  }
};
struct Leg { int node, edge; bool chance; };
struct Sample {
  vector<Leg> legs{};
  double terminal = 0;
  bool chance = false, proven = false;
};
struct Tree {
  int seat, width;
  Solver solver;
  double proofAllowance;
  std::unordered_map<std::string, int> graph{};
  vector<Decision> states{};
  Tree(int seat, int width, double available)
      : seat(seat), width(width), solver{seat}, proofAllowance(available * .32) {}

  bool walk(State world, const Edge &arm, SearchBudget &b, Sample &out, bool allowProof) {
    out.chance = follow(world, arm.path, b);
    // Expand a single new decision per trajectory. No game state or sampled
    // deal is kept in the graph. New stochastic outcomes are separate nodes.
    while (world.phase != Over) {
      if (b.exhausted()) return false;
      auto key = observation(world);
      auto it = graph.find(key);
      if (it == graph.end()) {
        if (states.size() >= 6000) break; // keep sampling with the public policy
        it = graph.emplace(std::move(key), int(states.size())).first;
        states.push_back({world.actor});
        ++trace.states;
      } else ++trace.reused;
      auto &node = states[it->second];
#if WC_HYBRID_REV >= 22
      // Keep the transposition table across visits. Spend larger slices
      // only on frequently revisited, still unresolved public states.
      if (allowProof && !node.proof.valid && node.visits >= node.retryAt &&
          proofAllowance > trace.proofMs && world.round >= 3) {
        double ms = node.retryAt == 0 ? 6. : node.retryAt == 8 ? 20. : 55.;
        node.retryAt = node.retryAt == 0 ? 8 : node.retryAt == 8 ? 64 : 1000000000;
        node.proof = solver.probe(world,b,std::min(ms,proofAllowance-trace.proofMs));
      }
#else
      if (allowProof && !node.tried && proofAllowance > trace.proofMs && world.round >= 3) {
        node.tried = true;
        node.proof = solver.probe(world, b, std::min(9., proofAllowance - trace.proofMs));
      }
#endif
      if (node.proof.valid) {
        out.terminal = node.proof.value;
        out.proven = true;
        return !b.exhausted();
      }
#if WC_HYBRID_REV >= 21
      node.expand(world, b, width);
      if (node.edges.empty() || b.exhausted()) return false;
#else
      if (node.edges.empty()) {
        for (auto &p : proposals(world, b, width, true))
          node.edges.push_back({std::move(p)});
        if (node.edges.empty() || b.exhausted()) return false;
        ++trace.expanded;
        trace.edges += int(node.edges.size());
      }
#endif
      int edge = node.select(seat);
      const bool chance = follow(world, node.edges[edge].path, b);
      out.legs.push_back({it->second, edge, chance});
      if (!node.visits) break;
    }
    out.proven = world.phase == Over;
    if (!finish(world, b, width)) return false;
    out.terminal = result(world, seat);
    return true;
  }

  void commit(Edge &arm, const Sample &sample) {
    ++trace.simulations;
    trace.depth = std::max(trace.depth, int(sample.legs.size()) + 1);
    double v = sample.terminal;
    bool proof = sample.proven;
    for (auto step = sample.legs.rbegin(); step != sample.legs.rend(); ++step) {
      auto &node = states[step->node];
      ++node.visits;
      node.sum += sample.terminal;
      auto &e = node.edges[step->edge];
      // At a fresh frontier a rollout is a sample, not a solved successor.
      if (step == sample.legs.rbegin() && !proof) {
#if WC_HYBRID_REV >= 21
        // Edge::update averages chance outcomes exactly once. A batch
        // may contain several visits to this same unexpanded frontier.
        if (step->chance) ++trace.chanceSamples;
        else
#endif
          v = (e.sum + sample.terminal) / (e.visits + 1);
      }
      e.update(sample.terminal, v, step->chance, proof);
      if (node.actor != seat && node.edges.size() > 1) ++trace.opponents;
      if (step->chance) ++trace.reveals;
      v = node.backup(seat);
      proof = false; // a beam is never an exhaustive legal-action proof
    }
    if (sample.chance) ++trace.reveals;
    if (sample.legs.empty() && !proof) {
#if WC_HYBRID_REV >= 21
      if (sample.chance) ++trace.chanceSamples;
      else
#endif
        v = (arm.sum + v) / (arm.visits + 1);
    }
    arm.update(sample.terminal, v, sample.chance, proof);
    if (arm.solved) ++trace.provenArms;
  }
};

Path decide(const State &s, const vector<Action> &actions, vector<Trial> &trials,
            size_t ordinary, int difficulty, SearchBudget &b) {
  vector<Edge> arms;
  vector<Trial> paired;
  vector<Action> roots;
  vector<bool> scoring;
  const State publicWorld = sampleHidden(s, 0);
  auto add = [&](Path path, bool extra) {
    if (path.empty() || std::any_of(arms.begin(), arms.end(),
        [&](const Edge &other) { return path == other.path; })) return;
    if (std::find(roots.begin(), roots.end(), path.front()) == roots.end())
      roots.push_back(path.front());
    arms.push_back({std::move(path)});
    paired.emplace_back();
    scoring.push_back(extra);
  };
  for (size_t i = 0; i < trials.size(); ++i)
    add(prefix(publicWorld, trials[i].plan.path, b), i >= ordinary);

  // A transposition in the beam can otherwise hide a legal first exchange.
  for (auto a : actions) {
    if (std::find(roots.begin(), roots.end(), a) != roots.end()) continue;
    Path path{a};
    auto next = advance(publicWorld, a);
    ++b.nodes;
    if (!turnDone(next, s) && !reveal(publicWorld, next) && !b.exhausted()) {
      auto followups = proposals(next, b, 48, false);
      if (!followups.empty())
        path.insert(path.end(), followups.front().begin(), followups.front().end());
    }
    add(std::move(path), false);
  }
  diagnostics.retainedRoots = int(roots.size());
  diagnostics.candidates = int(arms.size());
  diagnostics.scoringCandidates = int(std::count(scoring.begin(), scoring.end(), true));
  Tree tree(s.actor, difficulty == 2 ? 24 : 16, std::max(0., b.deadline - wc_now()));
  vector<size_t> active;
  for (size_t i = 0; i < arms.size(); ++i) active.push_back(i);
  while (!b.exhausted()) {
    const uint32_t salt = uint32_t(diagnostics.worlds + 1) * 0x85ebca6bu;
    vector<Sample> batch(active.size());
    bool ok = true;
    for (size_t k = 0; k < active.size(); ++k) {
      auto &arm = arms[active[k]];
      if (arm.solved) continue;
      if (!tree.walk(sampleHidden(s, salt), arm, b, batch[k], diagnostics.worlds > 0)) {
        ok = false;
        break;
      }
    }
    // No action may observe another candidate's statistics in the same deal.
    if (!ok || b.exhausted()) { ++trace.incomplete; break; }
    for (size_t k = 0; k < active.size(); ++k) {
      size_t i = active[k];
      if (!arms[i].solved) tree.commit(arms[i], batch[k]);
      const double v = arms[i].solved ? arms[i].estimate : batch[k].terminal;
      paired[i].sum += v;
      paired[i].outcomes.push_back(v);
    }
    ++diagnostics.worlds;
    diagnostics.comparedRoots = diagnostics.retainedRoots;
    std::stable_sort(active.begin(), active.end(), [&](size_t a, size_t c) {
      return arms[a].estimate > arms[c].estimate;
    });
    // Cover every root with a common world before allocating proof time.
    if (diagnostics.worlds == 1) {
      auto proof = tree.solver.probe(publicWorld, b, tree.proofAllowance * .55);
      if (proof.valid && !proof.path.empty()) {
        trace.provenRoot = 1;
        diagnostics.reason = 6;
        diagnostics.active = int(active.size());
        return proof.path;
      }
    }
    if (std::all_of(active.begin(), active.end(), [&](size_t i) { return arms[i].solved; })) {
      diagnostics.reason = 5; // retained paths only
      break;
    }
    const auto best = active.front();
    // Eliminate only on agreed tree ordering and paired terminal evidence.
    for (size_t j = active.size(); j > 2; --j) {
      auto i = active[j - 1];
      if (arms[best].estimate > arms[i].estimate && convincinglyWorse(paired[best], paired[i])) {
        active.erase(active.begin() + (j - 1));
        ++diagnostics.eliminated;
      }
    }
  }
  if (!diagnostics.reason) diagnostics.reason = 3;
  diagnostics.active = int(active.size());
  diagnostics.selectedScoringCandidate = scoring[active.front()];
  return arms[active.front()].path;
}
} // namespace hybrid
