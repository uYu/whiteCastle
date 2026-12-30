// Consult the simulated state, including when a rollout crosses rounds.
// Keep total(), score() and terminalMargin() identical to the parent.
bool priceStock(const State &s) {
  return s.round >= 3 || s.phase == Over;
}

double proposalScore(const State &s, int seat) {
  if (priceStock(s)) return total(s, seat);
  auto points = score(s, seat);
  return points[0] + points[3] + points[4] + points[5] + points[6];
}
