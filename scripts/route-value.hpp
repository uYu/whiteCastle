// Evaluation only. The canonical score already contains the entire realised
// inside * strength product. Estimate only the incremental value of pairing an
// existing piece with a future one. Never multiply two speculative increments.
namespace routeEval {
struct Pairing {
  int inside = 0, strength = 0;
  double extraEntries = 0, extraStrength = 0;

  Pairing(const Player &p, int left) {
    for (const auto &c : p.court) inside += c.floor > 0;
    for (int w : p.warrior) strength += yards[w].value;
    if (left <= 0) return;

    // Conservative opportunity prior per unplayed action. Readiness is
    // fractional because both sides can still change the available actions.
    const double opportunities = .20 * left;
    const bool atGate = int(p.court.size()) > inside;
    const double access = atGate ? 1. : (p.res[3] >= 2 ? .8 : .55);
    const double climb = p.res[2] >= 2 ? 1. : .65;
    extraEntries = std::min(5. - inside, opportunities * access * climb);
    int available = 0, strengthSum = 0;
    for (const auto &y : yards) if (p.res[1] >= y.cost) {
      ++available;
      strengthSum += y.value;
    }
    const double ready = available ? double(strengthSum) / available : .55;
    extraStrength = std::min(5. - p.warrior.size(), opportunities) * ready;
  }

  double premium() const {
    return .5 * (strength * extraEntries + inside * extraStrength);
  }
};
inline int left(const State &s, const Player &p) {
  return (3 - s.round) * 3 + 3 - p.turns;
}
inline double pendingStrength(const State &s, const Player &p) {
  const Pairing pair(p, left(s,p) - 1);
  return pair.inside + .5 * pair.extraEntries;
}

// Prior for the bridge in the first coordinate. With three dice left the
// round has ended. Average over nonempty bridges until then, without looking
// at hidden rolls. Strategic removals are resolved by the normal rollouts.
inline double bridgeChance(int a, int b, int c) {
  static const auto table = [] {
    std::array<double,64> p{};
    for (int i=1;i<=3;++i) for (int j=0;j<=3;++j) for (int k=0;k<=3;++k) {
      int n=i*16+j*4+k;
      p[n] = i+j+k<=3 ? 1. :
          (p[n-16] + (j?p[n-4]:0.) + (k?p[n-1]:0.)) / (1+(j>0)+(k>0));
    }
    return p;
  }();
  return table[16*std::min(a,3)+4*std::min(b,3)+std::min(c,3)];
}
inline double repeats(const State &s, const Garden &g) {
  if (s.round >= 3 || s.phase == Over) return 0.;
  const double later = (2-s.round) * bridgeChance(3,3,3);
  // NextA has already enqueued the current round's payouts. A new gardener
  // obtained during that resolution cannot enter the current queue again.
  if (s.phase == Resolve && s.turn == 6) return later;
  const int i=g.bridge;
  return later + bridgeChance(int(s.bridges[i].size()),
                              int(s.bridges[(i+1)%3].size()),
                              int(s.bridges[(i+2)%3].size()));
}
} // namespace routeEval
