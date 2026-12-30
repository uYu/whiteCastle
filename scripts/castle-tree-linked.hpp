#pragma once
#include "castle-tree-value.hpp"

namespace castle_tree {
// Count estimates, including a final incomplete comparison batch. Only complete
// batches are allowed to update the linked search, as in the baseline.
static int evaluations = 0;

// This probe is attached only to the continuation beyond the linked horizon.
// Let the normal rollout resolve the garden and roll any new dice first.
struct LinkedEstimate {
  int perspective;
  bool observed = false;
  double margin = 0;

  void observe(const State &s) {
    if (observed || s.phase != Turn) return;
    margin = estimate(s, perspective);
    observed = true;
    ++evaluations;
  }

  double backedUp(double terminal) const {
    // If the linked search already reached Over, keep the exact score and
    // initiative tiebreak. Otherwise average two forecasts of the same margin.
    return observed ? 0.5 * (terminal + margin) : terminal;
  }
};
} // namespace castle_tree
