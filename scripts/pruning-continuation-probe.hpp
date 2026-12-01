void writeAction(const Action &a);
struct ProbeCandidate { uint32_t salt = 0; vector<Action> path; vector<uint64_t> keys; };
struct ProbeStep {
  int round = 0, turn = 0, actor = 0, phase = 0;
  bool fallback = false;
  vector<Action> path;
  std::array<int, 14> before{}, after{};
};
static bool probeCapture = false;
static int probeActor = 0;
static vector<ProbeStep> probeSteps;
std::array<int, 14> probeScores(const State &s) {
  std::array<int, 14> scores{};
  const auto a = score(s, probeActor), b = score(s, 1-probeActor);
  std::copy(a.begin(), a.end(), scores.begin());
  std::copy(b.begin(), b.end(), scores.begin()+7);
  return scores;
}
ProbeStep beginProbeStep(const State &s) {
  ProbeStep step;
  if (probeCapture) {
    step.round=s.round; step.turn=s.turn; step.actor=s.actor;
    step.phase=s.phase; step.before=probeScores(s);
  }
  return step;
}
void endProbeStep(ProbeStep step, const State &s) {
  step.after=probeScores(s); probeSteps.push_back(std::move(step));
}
void writeProbeSummary(const State &s, int actor) {
  for (int i : {actor, 1-actor}) {
    const auto &p=s.players[i]; int floors=0;
    for(const auto &c:p.court)floors+=c.floor;
    put(p.court.size());put(p.warrior.size());put(p.garden.size());put(floors);
    for(int r=0;r<5;r++)put(p.res[r]);put(p.influence);
  }
}
void writeProbeStep(const ProbeStep &step) {
  put(step.round);put(step.turn);put(step.actor);put(step.phase);put(step.fallback);
  for(int v:step.before)put(v);for(int v:step.after)put(v);
  put(step.path.size());for(const auto &a:step.path)writeAction(a);
}
