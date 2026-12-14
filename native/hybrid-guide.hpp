// Included inside hybrid. Both the training export and inference stop at
// the first public information boundary. No card identity, seed or RNG.
using GuideFeatures = std::array<float, 48>;
GuideFeatures guideFeatures(const State &start, const State &end) {
  GuideFeatures x{};
  const int seat = start.actor;
  const auto &p = start.players[seat], &q = end.players[seat];
  for (int j = 0; j < 6; ++j) {
    x[j] = p.res[j] / 8.f;
    x[6+j] = start.players[1-seat].res[j] / 8.f;
    x[12+j] = (q.res[j] - p.res[j]) / 3.f;
  }
  auto before = score(start,seat), opp = score(start,1-seat), after = score(end,seat);
  for (int j = 0; j < 7; ++j) {
    x[18+j] = (before[j] - opp[j]) / 12.f;
    x[25+j] = (after[j] - before[j]) / 5.f;
  }
  x[32] = start.round / 3.f;
  x[33] = start.turn / 6.f;
  x[34] = p.influence / 15.f;
  x[35] = (q.influence - p.influence) / 3.f;
  x[36] = float(q.court.size()) - float(p.court.size());
  x[37] = float(q.warrior.size()) - float(p.warrior.size());
  x[38] = float(q.garden.size()) - float(p.garden.size());
  x[39] = float(q.lantern.size()) - float(p.lantern.size());
  x[40] = p.court.size() / 5.f;
  x[41] = p.warrior.size() / 5.f;
  x[42] = p.garden.size() / 5.f;
  x[43] = p.lantern.size() / 5.f;
  x[44] = (total(start,seat) - total(start,1-seat)) / 20.;
  x[45] = (total(end,seat) - total(start,seat)) / 10.;
  x[46] = start.order.front() == seat;
  x[47] = !turnDone(end,start);
  return x;
}

#ifndef WC_TRAIN_GUIDE
#include "hybrid-weights.hpp"
std::array<float,2> predict(const GuideFeatures &x) {
  std::array<float,2> y{guideBias[0],guideBias[1]};
  for (size_t i = 0; i < std::size(guideHidden); ++i) {
    float v = guideHidden[i];
    for (size_t j = 0; j < x.size(); ++j) v += x[j] * guideInputs[i][j];
    v = std::max(v,0.f);
    for (size_t j = 0; j < y.size(); ++j) y[j] += v * guideOutputs[j][i];
  }
  return y;
}

// The heads affect ordering only. Proofs and tree values always use C++
// scores. Do not plan or evaluate past a reveal using the future deal.
void guide(const State &s, vector<Path> &paths, SearchBudget &b) {
  if (s.phase != Turn || paths.size() < 2) return;
  State publicWorld = sampleHidden(s, 0x3762dd45u);
  vector<std::pair<float,int>> order;
  for (int i = 0; i < int(paths.size()); ++i) {
    if (b.exhausted()) return;
    State end = publicWorld;
    follow(end,paths[i],b);
    auto heads = predict(guideFeatures(publicWorld,end));
    const float bonus = std::clamp(heads[0],-4.f,4.f) + .35f*std::tanh(heads[1]*.5f);
    order.push_back({bonus - .18f*i,i});
  }
  ++trace.guided;
  std::stable_sort(order.begin(),order.end(),[](auto a,auto b){return a.first > b.first;});
  if (order.front().second != 0) ++trace.reordered;
  vector<Path> sorted;
  for (auto item : order) sorted.push_back(std::move(paths[item.second]));
  paths.swap(sorted);
}
#endif
