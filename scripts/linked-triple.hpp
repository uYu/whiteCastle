#ifdef WC_LINKED_CONTRAST
enum ContrastStat { Diverse = 8, CrossChecks, CrossChanges, PureInitial,
                    PureComparison, PureToMain, MainToPure, PureFinal };
static std::array<int, 16> counters{};
#else
// Included inside namespace linked after the ordinary shortlist builder.
// Nothing in this file changes legal moves, the opening or the scoring rules.
static std::array<int, 8> counters{};
#endif
enum Stat { Train, Deep, Third, Validate, Alternate, Reversed, Known, Finalists };
extern "C" int triple_stat(int i) {
  return i >= 0 && i < int(counters.size()) ? counters[i] : -1;
}

struct Observation : Sample {
  int third = 0, known = 0;
  bool differentReply = false;
#ifdef WC_LINKED_CONTRAST
  int crossChecks = 0, crossChanges = 0, checkedSeats = 0;
#endif
};
#ifdef WC_LINKED_CONTRAST
bool compareFresh(const State &, const Choice &, SearchBudget &, int,
                  const Arm *&, Observation &);
#endif

// Arm rewards are already oriented towards the player making that choice.
// During verification use a fixed, sample-size-discounted recommendation.
// New observations follow the public proposal order. No UCB or learning here.
const Arm &recommend(const Choice &menu, const Arm *skip = nullptr) {
  const Arm *best = nullptr;
  double bestValue = -1e99;
  for (const auto &a : menu.arms) {
    if (&a == skip) continue;
    if (!best) best = &a;
    if (a.visits == 0) continue;
    const double v = a.sum / a.visits - 4. / std::sqrt(double(a.visits));
    if (v > bestValue) { best = &a; bestValue = v; }
  }
  return *best;
}

int diceUsed(const State &s, int seat) {
  return (s.round - 1) * 3 + s.players[seat].turns;
}

// Horizon counts complete dice of the original actor, including the proposed
// action. Follow actual turns through exchanges, reveals and round-end rewards.
bool examine(State n, const State &source, const Trial &trial, Candidate &candidate,
             SearchBudget &budget, int width, int horizon, bool frozen,
             bool challenge, Observation &sample) {
  applyTrial(n, trial, budget);
  const int actor = source.actor;
  const int start = diceUsed(source, actor);
  while (n.phase != Over && diceUsed(n, actor) < start + horizon) {
    if (budget.exhausted()) return false;
    if (n.phase == Round) {
      n = advance(std::move(n), {NextA});
      ++budget.nodes;
      continue;
    }
    const int seat = n.actor;
    const int before = diceUsed(n, seat);
    const auto key = publicHash(n);
    auto it = candidate.choices.find(key);
    Choice transient;
    if (it == candidate.choices.end()) {
      transient = propose(n, budget, width * 3);
      if (budget.exhausted() || transient.arms.empty()) return false;
      if (!frozen && candidate.choices.size() < 256)
        it = candidate.choices.emplace(key, std::move(transient)).first;
    }
    const bool stored = it != candidate.choices.end();
    Choice &menu = stored ? it->second : transient;
    const Arm *arm;
    if (frozen) {
      arm = &recommend(menu);
#ifdef WC_LINKED_CONTRAST
      // A newly rolled board usually has no policy from the training pass.
      // Compare fresh continuations before testing an alternative reply.
      if (n.phase == Turn && n.round > source.round && !arm->visits &&
          menu.arms.size() > 1 && !(sample.checkedSeats & (1 << seat)) &&
          !compareFresh(n,menu,budget,width,arm,sample)) return false;
#endif
      // Test a second public reply only once, at a real opponent die start.
      // Never pick a reply by looking at the hidden outcome of this rollout.
      if (challenge && seat != actor && n.phase == Turn && menu.arms.size() > 1) {
        arm = &recommend(menu, arm);
        sample.differentReply = true;
        challenge = false;
      }
      if (seat == actor && before > start && arm->visits) ++sample.known;
    } else if (stored) {
      Arm &chosen = menu.select();
      arm = &chosen;
      sample.decisions.push_back({&chosen, seat});
    } else {
      arm = &menu.arms.front();
    }
    for (const auto &a : arm->path) {
      n = advance(std::move(n), a);
      ++budget.nodes;
    }
    if (diceUsed(n, seat) > before) {
      if (seat != actor) ++sample.replies;
      else if (before == start + 1) ++sample.follows;
      else if (before == start + 2) ++sample.third;
    }
  }
  if (!rolloutPolicy(n, budget, width, 2) || budget.exhausted()) return false;
  sample.margin = terminalMargin(n, actor);
  return true;
}

void recordBranches(const Observation &s) {
  diagnostics.replyBranches += s.replies;
  diagnostics.followBranches += s.follows;
  counters[Third] += s.third;
  counters[Known] += s.known;
#ifdef WC_LINKED_CONTRAST
  counters[CrossChecks] += s.crossChecks;
  counters[CrossChanges] += s.crossChanges;
#endif
}

struct Evidence {
  double sum = 0, squares = 0;
  int n = 0;
  void add(double x) { sum += x; squares += x*x; ++n; }
  double mean() const { return n ? sum/n : 0.; }
  double error() const {
    if (n < 2) return 0.;
    return std::sqrt(std::max(0., (squares - sum*sum/n) / (n-1)) / n);
  }
  double lower() const { return mean() - error(); }
};

// Compare paired differences in the same sampled worlds. The two finalists
// are the screening incumbent and the most credible challenger.
struct Race {
  size_t challenger = 1;
  double gain = -1e99;
  bool close = false;
};
struct Prior { double mean = 0, weight = 0; };
vector<Prior> screeningPriors(const vector<Candidate> &c, const vector<Trial> &trials) {
  vector<Prior> result(c.size());
  const auto &b = trials[c.front().id].outcomes;
  for (size_t i=1; i<c.size(); ++i) {
    const auto &a = trials[c[i].id].outcomes;
    const size_t common = std::min(a.size(), b.size());
    if (!common) continue;
    double sum = 0;
    for (size_t j=0; j<common; ++j) sum += a[j] - b[j];
    result[i] = {sum / common, std::min(6., std::sqrt(double(common)))};
  }
  return result;
}
Race rankRace(const vector<Candidate> &c, const vector<Prior> &priors, int n) {
  Race race;
  double first = 0, second = -1e99, firstError = 0, secondError = 0;
  for (size_t i=1; i<c.size(); ++i) {
    const Evidence paired{c[i].sum, c[i].squares, n};
    const double w = priors[i].weight;
    const double estimate = (paired.sum + w * priors[i].mean) / (n+w);
    const double error = paired.error();
    if (estimate - error > race.gain) {
      race.challenger = i;
      race.gain = estimate - error;
    }
    if (estimate > first) {
      second = first; secondError = firstError;
      first = estimate; firstError = error;
    } else if (estimate > second) {
      second = estimate; secondError = error;
    }
  }
  // Small samples require room for uncertainty even if ties yield zero variance.
  race.close = first-second <= 2. + 1.5*(firstError + secondError);
  return race;
}

#ifdef WC_LINKED_CONTRAST
#include "linked-contrast.hpp"
#endif

size_t review(const State &source, const vector<Trial> &trials, size_t incumbent,
              SearchBudget &budget, int width) {
  auto candidates = shortlist(trials, incumbent, source);
#ifdef WC_LINKED_CONTRAST
  counters[PureInitial] = counters[PureFinal] = trials[incumbent].pure;
  reserveKinds(candidates,trials,source.actor);
#endif
  if (candidates.size() < 2) return incumbent;
  diagnostics.linkedCandidates = int(candidates.size());
  const auto priors = screeningPriors(candidates,trials);
  const bool canDeepen = diceUsed(source,source.actor) + 3 <= 9;
  const double start = wc_now();
#ifdef WC_LINKED_CONTRAST
  const double exploreUntil = start + .46 * (budget.deadline - start);
#else
  const double exploreUntil = start + .60 * (budget.deadline - start);
#endif
  Race race;
  while (!budget.exhausted()) {
    const double begin = wc_now();
    const bool deep = canDeepen && counters[Train] >= 2 && race.close;
    const uint32_t salt = 0x40f71a23u ^ (uint32_t(counters[Train]+1) * 0x9e3779b9u);
    vector<Observation> batch(candidates.size());
    bool complete = true;
    for (size_t i=0; i<candidates.size(); ++i) {
      auto &c = candidates[i];
      if (!examine(sampleHidden(source,salt),source,trials[c.id],c,budget,width,
                   deep ? 3 : 2,false,false,batch[i])) { complete = false; break; }
    }
    if (!complete) break;
    ++counters[Train];
    counters[Deep] += deep;
    ++diagnostics.linkedWorlds;
    for (size_t i=0; i<candidates.size(); ++i) {
      const auto &sample = batch[i];
      recordBranches(sample);
      for (auto [arm,seat] : sample.decisions) {
        ++arm->visits;
        arm->sum += seat == source.actor ? sample.margin : -sample.margin;
      }
      const double delta = sample.margin - batch.front().margin;
      candidates[i].sum += delta;
      candidates[i].squares += delta*delta;
    }
    race = rankRace(candidates,priors,counters[Train]);
    const double now = wc_now();
    // Switch phases between whole batches. All unused time goes to verifying
    // the frozen choices, including the time saved by a small shortlist.
    if (counters[Train] >= 2 &&
        (now >= exploreUntil || now + (now-begin)*1.6 >= budget.deadline)) break;
  }

  if (!counters[Train]) return incumbent;
#ifdef WC_LINKED_CONTRAST
  return verifyContrasts(source,trials,candidates,priors,race,canDeepen,budget,width);
#else
  const auto challenger = race.challenger;
  const bool exploratory = race.gain > 0;
  const int depth = canDeepen && (race.close || counters[Deep]) ? 3 : 2;
  Evidence main, alternate;
  // Distinct salts from screening and training. Compare paired policies, not
  // the best score obtained while exploring. Do not feed these outcomes back.
  while (!budget.exhausted()) {
    const bool challenge = counters[Validate] % 3 == 2;
    const uint32_t salt = 0xb1497d55u ^ (uint32_t(counters[Validate]+1)*0x27d4eb2du);
    Observation pair[2];
    bool complete = true;
    for (size_t i=0; i<2; ++i) {
      auto &c = candidates[i ? challenger : 0];
      if (!examine(sampleHidden(source,salt),source,trials[c.id],c,budget,width,
                   depth,true,challenge,pair[i])) { complete=false; break; }
    }
    if (!complete) break;
    ++counters[Validate];
    ++diagnostics.linkedWorlds;
    counters[Finalists] = 2;
    recordBranches(pair[0]); recordBranches(pair[1]);
    const bool switched = pair[0].differentReply || pair[1].differentReply;
    counters[Alternate] += switched;
    (switched ? alternate : main).add(pair[1].margin-pair[0].margin);
  }
  if (diagnostics.linkedWorlds < 3) return incumbent;
  // With insufficient holdout evidence, retain the result backed by the
  // completed training batches. A weak alternative cannot rescue a loss
  // against the opponent's strongest estimated reply.
  bool change = counters[Train] >= 3 && exploratory;
  if (main.n >= 2 && counters[Validate] >= 3) {
    const double usual = main.lower();
    const double stressed = alternate.n ? alternate.lower() : usual;
    change = .75*usual + .25*std::min(usual,stressed) > 0;
    counters[Reversed] = change != exploratory;
  }
  diagnostics.linkedChanged = change;
  if (coverage[2] && change && challenger+1 == size_t(coverage[2])) coverage[3] = 1;
  return change ? candidates[challenger].id : incumbent;
#endif
}
