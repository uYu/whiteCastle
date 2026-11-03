import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import type { Action, Currency, Game } from "../game/types.ts";
import { LABEL } from "../game/data.ts";
import { spaceValue } from "../game/engine.ts";
import { Glyph } from "./Art.tsx";
export type ResourceFlight = {
  id: string;
  player: number;
  resource: Currency | "influence";
  amount: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  delay: number;
};
const center = (
  element: Element | null,
  fallback: { x: number; y: number },
) => {
  if (!element) return fallback;
  const r = element.getBoundingClientRect();
  return {
    x: Math.max(28, Math.min(window.innerWidth - 28, r.x + r.width / 2)),
    y: Math.max(34, Math.min(window.innerHeight - 40, r.y + r.height / 2)),
  };
};
export function resourceFlights(
  before: Game,
  after: Game,
  action: Action,
): ResourceFlight[] {
  const player = before.actor,
    old = before.players[player],
    next = after.players[player],
    costs: Partial<Record<Currency, number>> = {};
  if (action.type === "place") {
    const ds = before.bridges[action.color],
      die = action.side === "left" ? ds[0] : ds.at(-1)!;
    costs.coin = Math.max(0, spaceValue(action.space) - die.value);
  } else if (action.type === "garden")
    costs.food = before.gardens[action.index].cost;
  else if (action.type === "warrior")
    costs.iron = before.yards[action.yard].cost;
  else if (action.type === "gate") costs.coin = 2;
  else if (action.type === "climb") costs.pearl = action.steps === 1 ? 2 : 5;
  else if (action.type === "trade")
    costs.seal = action.resource === "coin" ? 1 : 2;
  else if (action.type === "pay") {
    const task = before.pending[0];
    if (task?.kind === "pay") costs[task.resource] = task.n;
    else if (task?.kind === "influence") {
      const n = old.influence + 1;
      costs.seal = n === 6 ? 1 : n === 11 ? 2 : n === 15 ? 3 : 0;
    }
  }
  const anchor =
    action.type === "place"
      ? action.space
      : action.type === "garden"
        ? `garden-${action.index}`
        : action.type === "warrior"
          ? `yard-${action.yard}`
          : action.type === "climb"
            ? action.room
            : action.type === "gate"
              ? "gate"
              : null;
  const originElement = anchor
    ? document.querySelector(`[data-motion-anchor="${anchor}"]`)
    : null;
  const fallback = center(document.querySelector(".decision-panel"), {
    x: window.innerWidth * 0.5,
    y: window.innerHeight * 0.4,
  });
  const origin = center(originElement, fallback);
  const flights: ResourceFlight[] = [];
  let sequence = 0;
  for (const resource of [
    "food",
    "iron",
    "pearl",
    "coin",
    "seal",
    "point",
    "influence",
  ] as const) {
    const resourceElement =
      document.querySelector(
        `[data-resource-motion-target="${player}-${resource}"]`,
      ) ??
      document.querySelector(
        `[data-resource-anchor="${player}-${resource}"]`,
      ) ??
      document.querySelector(`.player-summary.p${player}`);
    const endpoint = center(resourceElement, {
        x: 80 + sequence * 35,
        y: window.innerHeight - 35,
      }),
      cost = resource === "influence" ? 0 : (costs[resource] ?? 0),
      gain = next[resource] - old[resource] + cost;
    for (const amount of [-cost, gain]) {
      if (amount === 0) continue;
      flights.push({
        id: `${after.steps}-${resource}-${amount > 0 ? "in" : "out"}`,
        player,
        resource,
        amount,
        from: amount > 0 ? origin : endpoint,
        to: amount > 0 ? endpoint : origin,
        delay: sequence++ * 70,
      });
    }
  }
  return flights;
}
function FlightToken({
  flight: f,
  onFinish,
}: {
  flight: ResourceFlight;
  onFinish: (id: string) => void;
}) {
  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => {
    const timer = setTimeout(() => finish.current(f.id), 1300 + f.delay);
    return () => clearTimeout(timer);
  }, [f.id, f.delay]);
  return (
    <div
      className={`resource-flight ${f.amount < 0 ? "pay-flight" : "gain-flight"}`}
      style={
        {
          left: f.from.x,
          top: f.from.y,
          "--flight-x": `${f.to.x - f.from.x}px`,
          "--flight-y": `${f.to.y - f.from.y}px`,
          animationDelay: `${f.delay}ms`,
        } as CSSProperties
      }
      onAnimationEnd={() => finish.current(f.id)}
    >
      <Glyph kind={f.resource} size={27} />
      <b>
        {f.amount > 0 ? "+" : ""}
        {f.amount}
      </b>
      <small>{LABEL[f.resource]}</small>
    </div>
  );
}
export function ResourceMotion({
  flights,
  onFinish,
}: {
  flights: ResourceFlight[];
  onFinish: (id: string) => void;
}) {
  return (
    <div className="resource-motion-layer" aria-hidden="true">
      {flights.map((flight) => (
        <FlightToken key={flight.id} flight={flight} onFinish={onFinish} />
      ))}
    </div>
  );
}
