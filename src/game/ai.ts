import type { Action, Effect, Game, Player, Task } from "./types.ts";
import { advance, legalActions, total } from "./engine.ts";
import { domainRow } from "./data.ts";
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
function resourceValue(p: Player, resource: string) {
  if (resource === "coin") return p.coin < 3 ? 1.15 : p.coin < 8 ? 0.65 : 0.22;
  if (resource === "seal") return p.seal < 2 ? 1.35 : p.seal < 4 ? 0.8 : 0.25;
  if (resource === "point") return 1;
  const n = p[resource as "food" | "iron" | "pearl"];
  return (
    (resource === "pearl" ? 1.8 : 1.3) * (n < 2 ? 1.2 : n < 5 ? 0.85 : 0.4)
  );
}
export function effectValue(s: Game, e: Task, p: Player, depth = 0): number {
  if (depth > 3) return 0;
  const next = (e: Effect) => effectValue(s, e, p, depth + 1);
  switch (e.kind) {
    case "gain":
      return e.n * resourceValue(p, e.resource);
    case "resource":
      return (
        e.n *
        Math.max(...["food", "iron", "pearl"].map((r) => resourceValue(p, r)))
      );
    case "influence":
      return e.n * (p.influence < 14 ? 0.85 : 1.05);
    case "group":
      return sum(e.effects.map(next));
    case "choice":
      return Math.max(0, ...e.effects.map(next));
    case "pay":
      return p[e.resource] >= e.n
        ? Math.max(0, next(e.effect) - e.n * resourceValue(p, e.resource))
        : 0.1;
    case "courtier":
    case "court":
      return (
        (!("gate" in e) || e.gate
          ? p.courtiers.length < 5 && p.coin >= 2
            ? 1.8
            : 0
          : 0) +
        (!("climb" in e) || e.climb
          ? p.courtiers.some((c) => c.floor < 3) && p.pearl >= 2
            ? 5
            : 0
          : 0)
      );
    case "gardener":
      return p.gardeners.length < 5
        ? Math.max(
            0,
            ...s.gardens
              .filter((g, i) => !p.gardeners.includes(i) && g.cost <= p.food)
              .map(
                (g) =>
                  g.points -
                  g.cost * 0.8 +
                  next(g.effect) +
                  (3 - s.round) * 0.5,
              ),
          )
        : 0;
    case "warrior":
      return p.warriors.length < 5
        ? Math.max(
            0,
            ...s.yards
              .filter((y) => y.cost <= p.iron)
              .map(
                (y) =>
                  y.value *
                    Math.max(1, p.courtiers.filter((c) => c.floor > 0).length) -
                  y.cost * 0.7 +
                  sum(y.effects.map(next)),
              ),
          )
        : 0;
    case "lantern":
      return sum(p.lanterns.map(next));
    case "well":
      return (
        next({ kind: "gain", resource: "seal", n: 1 }) + sum(s.well.map(next))
      );
    case "domain":
      return Math.max(
        ...(["coral", "black", "white"] as const).map(
          (c) => next(domainRow(p.card, c)) + 2,
        ),
      );
    case "castle":
      return Math.max(
        0,
        ...s.rooms.flatMap((r) =>
          r.card.rows
            .filter(
              (x, i) =>
                (!e.light ||
                  !["courtier", "warrior", "gardener", "pay"].includes(
                    x.kind,
                  )) &&
                (!e.color || r.colors[i] === e.color),
            )
            .map(next),
        ),
      );
    case "favor":
      return Math.max(
        0,
        ...s.daimyo.effects
          .filter((_, i) => s.daimyo.taken[i] === null)
          .map(next),
      );
    case "overflow":
      return 0.3 * e.n;
    default:
      return 0;
  }
}
export function evaluate(s: Game, index: number): number {
  const p = s.players[index],
    remaining = (3 - s.round) * 3 + 3 - p.turns;
  const resources = sum(
    ["food", "iron", "pearl"].map((r) => {
      const n = p[r as "food"];
      return sum(
        Array.from({ length: n }, (_, i) => resourceValue({ ...p, [r]: i }, r)),
      );
    }),
  );
  const investment =
    p.courtiers.reduce(
      (v, c) =>
        v +
        (c.floor === 0 ? 1.6 : c.floor === 1 ? 1.2 : c.floor === 2 ? 0.8 : 0),
      0,
    ) +
    p.warriors.length * (3 - s.round) * 0.55;
  const lantern = sum(p.lanterns.map((e) => effectValue(s, e, p)));
  const gardenFuture = p.gardeners.reduce(
    (v, i) => v + (3 - s.round) * 0.55 * effectValue(s, s.gardens[i].effect, p),
    0,
  );
  return (
    total(s, index) +
    Math.min(1, remaining / 3) *
      (resources * 0.72 +
        Math.min(p.coin, 12) * 0.4 +
        Math.min(p.seal, 4) * 0.55 +
        investment +
        lantern * remaining * 0.38 +
        gardenFuture)
  );
}
function potential(s: Game, index: number) {
  if (s.actor !== index) return 0;
  return (
    sum(s.pending.slice(0, 5).map((t) => effectValue(s, t, s.players[index]))) *
    0.8
  );
}
function heuristic(s: Game, a: Action, index: number) {
  const n = advance(s, a);
  return {
    action: a,
    state: n,
    value:
      evaluate(n, index) + potential(n, index) - evaluate(n, 1 - index) * 0.22,
  };
}
function usefulActions(s: Game): Action[] {
  return legalActions(s).filter((a) => {
    if (a.type !== "trade") return true;
    const p = s.players[s.actor];
    if (a.resource === "coin")
      return p.coin < 4 || s.pending[0]?.kind === "overflow";
    return p[a.resource] < 3 || s.pending[0]?.kind === "overflow";
  });
}
export function chooseAction(
  s: Game,
  difficulty = s.config.difficulty,
): Action {
  const all = usefulActions(s);
  if (!all.length) throw Error("AI 没有合法行动");
  if (all.length === 1) return all[0];
  const index = s.actor;
  if (difficulty === "easy") {
    const scores = all.map((a) => heuristic(s, a, index));
    scores.sort((a, b) => b.value - a.value);
    const offset =
      (Math.imul(s.config.seed + s.steps, 1664525) >>> 0) %
      Math.min(4, scores.length);
    return scores[offset].action;
  }
  // Search complete action chains, including exchanges, card replacement and courtier continuations.
  // Every branch passes through the same legal-action generator used by the UI.
  const width = difficulty === "hard" ? 18 : 8,
    maxDepth = difficulty === "hard" ? 34 : 24;
  const roots = all
    .map((a) => heuristic(s, a, index))
    .sort((a, b) => b.value - a.value);
  let beam = roots
    .slice(0, width)
    .map((r) => ({ ...r, root: r.action, depth: 0 }));
  let best: { action: Action; value: number } | undefined;
  const start = performance.now(),
    budget = difficulty === "hard" ? 900 : 180;
  for (let depth = 0; depth < maxDepth && beam.length; depth++) {
    const children: typeof beam = [];
    for (const node of beam) {
      const done =
        node.state.actor !== index ||
        node.state.phase === "over" ||
        node.state.phase === "round" ||
        (node.state.phase === "turn" && node.state.turn > s.turn) ||
        (s.phase === "draft" && node.state.phase === "turn");
      if (done) {
        const value =
          evaluate(node.state, index) - evaluate(node.state, 1 - index) * 0.22;
        if (!best || value > best.value) best = { action: node.root, value };
        continue;
      }
      const next = usefulActions(node.state)
        .map((a) => heuristic(node.state, a, index))
        .sort((a, b) => b.value - a.value)
        .slice(0, 6);
      for (const n of next)
        children.push({
          ...n,
          root: node.root,
          depth: depth + 1,
          value: n.value - (depth + 1) * 0.005,
        });
    }
    beam = children.sort((a, b) => b.value - a.value).slice(0, width);
    if (performance.now() - start > budget) break;
  }
  if (best) return best.action;
  return beam[0]?.root ?? roots[0].action;
}
