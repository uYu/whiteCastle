import assert from 'node:assert/strict';

// Legacy candidate remains an all-neural policy. rollout-boundary is B.
export const VALUE_HOOK_MODES = [
  'candidate', 'rollout-boundary', 'default', 'completed',
  'root-completed', 'future-completed',
];
export function applyValueSearchHooks(source, mode) {
  assert.ok(VALUE_HOOK_MODES.includes(mode));
  const neural = mode === 'candidate';
  const mixed = mode === 'rollout-boundary';
  const rootFinished = neural || mixed || mode === 'completed' || mode === 'root-completed';
  const futureFinished = neural || mixed || mode === 'completed' || mode === 'future-completed';
  function replace(before, after) {
    assert.equal(source.split(before).length, 2, `Unexpected value-hook anchor: ${before}`);
    source = source.replace(before, after);
  }
  const hooks = `
// A frozen default policy is also used by paired diagnostic references.
static bool diagnosticForceDefault = false;
static int rolloutPriorityCalls = 0, rolloutModelValues = 0;
constexpr bool neuralRootPartial = ${neural || mixed};
constexpr bool neuralRootFinished = ${rootFinished};
constexpr bool neuralFuturePartial = ${neural};
constexpr bool neuralFutureFinished = ${futureFinished};
constexpr bool neuralDraft = ${neural || mixed};
constexpr bool neuralFallback = ${neural};
bool draftValueStage(const State &s) {
  // A drafted card can leave linked resource choices after phase changes to
  // Resolve, including the final card when the draft queue is already empty.
  return s.phase == Draft || (s.phase == Resolve && s.round == 1 && s.turn == 0 &&
      std::none_of(s.pending.begin(), s.pending.end(), [](const Effect &e) { return e.k == EndTurn; }));
}
bool learnedPartial(const State &start, bool future) {
  return !diagnosticForceDefault && (draftValueStage(start) ? neuralDraft
      : future ? neuralFuturePartial : neuralRootPartial);
}
bool learnedFinished(const State &start, bool future) {
  return !diagnosticForceDefault && (draftValueStage(start) ? neuralDraft
      : future ? neuralFutureFinished : neuralRootFinished);
}
double partialValue(const State &s, int index, const State &start, bool future) {
  const bool learned = learnedPartial(start, future);
  if (future && !learned) ++rolloutPriorityCalls;
  return learned ? neuralPositionValue(s, index) : defaultValue(s, index);
}
double finishedValue(const State &s, int index, const State &start, bool future) {
  const bool learned = learnedFinished(start, future);
  if (future && learned && s.phase != Over) ++rolloutModelValues;
  return learned ? neuralPositionValue(s, index) : defaultPositionValue(s, index);
}
double value(const State &s, int index) {
  const bool learned = !diagnosticForceDefault &&
      (draftValueStage(s) ? neuralDraft : neuralRootPartial);
  return learned ? neuralPositionValue(s, index) : defaultValue(s, index);
}
double rolloutFallbackValue(const State &s, int index) {
  const bool learned = !diagnosticForceDefault && neuralFallback;
  if (!learned) ++rolloutPriorityCalls;
  return learned ? neuralPositionValue(s, index) : defaultValue(s, index);
}
`;
  replace('vector<Action> useful(', hooks + '\nvector<Action> useful(');
  const scoringParameter = source.includes('SearchBudget &budget, vector<Node> *scoring = nullptr)')
    ? ', vector<Node> *scoring = nullptr' : '';
  replace(`SearchBudget &budget${scoringParameter}) {\n  // planTurn`,
    `SearchBudget &budget${scoringParameter}, bool future = false) {\n  // planTurn`);
  const begin = source.indexOf('vector<Node> planTurn(');
  const end = source.indexOf('uint64_t publicHash(', begin);
  let planner = source.slice(begin, end);
  assert.ok(planner.includes('node.v = positionValue(node.s, index);'));
  planner = planner
    .replace('value(n, index)', 'partialValue(n, index, start, future)')
    .replace('node.v = positionValue(node.s, index);', 'node.v = finishedValue(node.s, index, start, future);')
    .replace('value(next, index) - (depth + 1) * .002',
      'partialValue(next, index, start, future) - (learnedPartial(start, future) ? 0 : (depth + 1) * .002)')
    .replace('value(start, index)', 'partialValue(start, index, start, future)');
  source = source.slice(0, begin) + planner + source.slice(end);
  const futureArguments = scoringParameter ? ', nullptr, true' : ', true';
  replace('auto plan = planTurn(s, width, 1, local);', `auto plan = planTurn(s, width, 1, local${futureArguments});`);
  replace('double v = value(n, actor);', 'double v = rolloutFallbackValue(n, actor);');
  replace('  diagnostics = {};', '  diagnostics = {};\n  rolloutPriorityCalls = rolloutModelValues = 0;');
  // Preserve the two optional legacy rollout-boundary bridge diagnostics.
  replace('    put(diagnostics.cacheHit);', '    put(diagnostics.cacheHit);\n    put(rolloutPriorityCalls);\n    put(rolloutModelValues);');
  return source;
}
