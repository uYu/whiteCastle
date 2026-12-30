#pragma once
// Include after native/white_castle.cpp. Estimates are in endgame points.
// Use on fresh public turn boundaries only, never to rank half-paid chains.
namespace castle_manual {
struct Terms {
  double secured = 0, tempo = 0, stock = 0, development = 0, engine = 0, initiative = 0;
  double sum() const {
    return secured + tempo + stock + development + engine + initiative;
  }
  Terms operator-(const Terms &b) const {
    return {secured - b.secured, tempo - b.tempo, stock - b.stock,
            development - b.development, engine - b.engine, initiative - b.initiative};
  }
};

// A neutral prior for a garden paying out. A uniformly chosen subset of the
// remaining dice is removed. A depleted bridge has no payout this round.
inline double survival(int onBridge, int all, int draws) {
  double cleared = 1;
  for (int i = 0; i < onBridge; ++i)
    cleared *= double(std::max(0, draws - i)) / (all - i);
  return 1 - cleared;
}

inline Terms side(const State &s, int seat) {
  const auto &p = s.players[seat];
  const auto points = score(s, seat);
  Terms result;
  for (int part : points) result.secured += part;
  if (s.phase == Over) return result;
  const int left = (3 - s.round) * 3 + 3 - p.turns;
  if (left <= 0) return result;

  // Future flexibility and assets compete for the same time. Reserve part
  // of one action for conversion rather than counting all turns as free.
  // Matching future turns on both sides cancel in the margin.
  const double flexibility = left / (left + 1.);
  result.tempo = 4.0 * left * flexibility;
  double use = 0;
  for (int r = 0; r < 5; ++r) {
    const int count = r == 3 ? std::min(p.res[r], 12) : p.res[r];
    for (int i = 0; i < count; ++i) use += resourceValueAt(i, r);
  }
  // Cash and unused goods already have terminal points. Only the premium
  // over those points is available to convert, with diminishing returns.
  const double premium = std::max(0., .8 * use - points[1] - points[2]);
  const double capacity = 6.0 * left;
  result.stock = capacity * premium / (capacity + premium);

  // Assess current options for all three personnel actions alike. A better
  // menu helps only if the player still has opportunities to make use of it.
  double options = 0, domainValue = 0;
  for (int kind : {Courtier, Gardener, Warrior})
    options += effectValue(s, make(kind), p);
  for (int color = 0; color < 3; ++color) {
    domainValue += effectValue(s, effects[domainRow(p.card, color)], p);
    for (int id : visible(s, seat, color)) domainValue += effectValue(s, effects[id], p);
  }
  result.development = (options * .15 + domainValue * .06) * flexibility;

  // Estimate repeated activations using public rewards and bridge counts.
  double lantern = 0, gardensValue = 0;
  for (int id : p.lantern) lantern += effectValue(s, effects[id], p);
  if (s.round < 3) {
    int dice = 0;
    for (const auto &bridge : s.bridges) dice += int(bridge.size());
    for (int id : p.garden) {
      const auto &g = gardens[id];
      const double now = survival(int(s.bridges[g.bridge].size()), dice, 6 - s.turn);
      const double future = (2 - s.round) * survival(3, 9, 6);
      gardensValue += (now + future) * effectValue(s, effects[g.effect], p);
    }
  }
  result.engine = .45 * left * lantern + .75 * gardensValue;
  const double lead = p.influence - s.players[1 - seat].influence;
  result.initiative = (seat == s.actor ? .8 : 0.) +
                      .5 * (3 - s.round) * lead / (2. + std::abs(lead));
  return result;
}

inline Terms explain(const State &s, int seat) {
  return side(s, seat) - side(s, 1 - seat);
}
inline double estimate(const State &s, int seat) {
  if (s.phase != Turn && s.phase != Over) return positionValue(s, seat);
  return explain(s, seat).sum();
}
} // namespace castle_manual
