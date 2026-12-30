#pragma once
// Include after the core State and scoring definitions, with the exported
// weights directory on the C++ include path. No model is needed by the UI.
#include "castle-tree-features.hpp"
#include "castle-tree-weights.hpp"

namespace castle_tree {
inline double estimate(const State &s, int seat) {
  if (s.phase == Over) return total(s, seat) - total(s, 1 - seat);
  if (s.phase != Turn) return positionValue(s, seat);
  static_assert(featureCount == kFeatureCount);
  std::array<double, kFeatureCount> x{};
  size_t i = 0;
  features(s, [&](const char *, double v) { x[i++] = v; });
  const double result = x[1] + correction(x.data());
  return seat == 0 ? result : -result;
}
} // namespace castle_tree
