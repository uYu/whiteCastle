// The score already includes unused inventory. Credit only the positive
// difference between its discounted use value and the retained points.
double stockPremium(const Player &p, int moneyPoints, double horizon) {
  constexpr double scale = .80;
  const double factor = scale * horizon;
  const double money = std::min(p.res[3], 12) * .4 + std::min(p.res[4], 4) * .55;
  double premium = std::max(0., factor * money - moneyPoints);
  for (int r = 0; r < 3; ++r) {
    double use = 0;
    for (int i = 0; i < p.res[r]; ++i) use += resourceValueAt(i, r);
    premium += std::max(0., factor * .72 * use - stockPoints(p.res[r]));
  }
  return premium;
}

double evaluate(const State &s, int index) {
  const auto &p = s.players[index];
  const int remaining = (3 - s.round) * 3 + 3 - p.turns;
  const double horizon = std::clamp(remaining / 3., 0., 1.);
  const auto scores = score(s, index);
  double base = 0;
  for (int points : scores) base += points;
