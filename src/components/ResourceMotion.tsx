import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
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
  duration: number;
};
export type ResourceReceiptData = {
  id: number;
  rewards: ResourceFlight[];
  before?: Game;
  action?: Action;
};

export function ResourceReceipt({
  receipt,
  players,
  duration,
  onFinish,
}: {
  receipt: ResourceReceiptData;
  players: string[];
  duration: number;
  onFinish: (id: number) => void;
}) {
  const finish = useRef(onFinish);
  finish.current = onFinish;
  useEffect(() => {
    const timer = setTimeout(() => finish.current(receipt.id), duration);
    return () => clearTimeout(timer);
  }, [receipt.id, duration]);
  return (
    <aside className="resource-receipt" role="status" aria-label="资源到账">
      {players.map((name, index) => {
        const rewards = receipt.rewards.filter(
          (reward) => reward.player === index,
        );
        if (!rewards.length) return null;
        return (
          <div className="resource-receipt-item" key={index}>
            <strong>{name}获得</strong>
            {rewards.map((reward) => (
              <span
                className="resource-receipt-token"
                key={reward.id}
                data-reward-resource={reward.resource}
              >
                <Glyph kind={reward.resource} size={28} />
                <b>+{reward.amount}</b>
                {LABEL[reward.resource]}
              </span>
            ))}
          </div>
        );
      })}
    </aside>
  );
}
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
  speed: number,
): ResourceFlight[] {
  const old = before.players[before.actor],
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
  for (let player = 0; player < before.players.length; player++) {
    const oldPlayer = before.players[player],
      next = after.players[player];
    for (const resource of [
      "food",
      "iron",
      "pearl",
      "coin",
      "seal",
      "point",
      "influence",
    ] as const) {
      const cost =
          resource === "influence" || player !== before.actor
            ? 0
            : (costs[resource] ?? 0),
        gain = next[resource] - oldPlayer[resource] + cost;
      if (!cost && !gain) continue;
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
      });
      for (const amount of [-cost, gain]) {
        if (amount === 0) continue;
        flights.push({
          id: `${after.steps}-${player}-${resource}-${amount > 0 ? "in" : "out"}`,
          player,
          resource,
          amount,
          from: amount > 0 ? origin : endpoint,
          to: amount > 0 ? endpoint : origin,
          delay: (sequence++ * 55) / speed,
          duration: Math.max(220, 760 / speed),
        });
      }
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
    const timer = setTimeout(
      () => finish.current(f.id),
      f.duration + f.delay + 100,
    );
    return () => clearTimeout(timer);
  }, [f.id, f.delay, f.duration]);
  return (
    <div
      className={`resource-flight ${f.amount < 0 ? "pay-flight" : "gain-flight"}`}
      style={
        {
          left: f.from.x,
          top: f.from.y,
          "--flight-x": `${f.to.x - f.from.x}px`,
          "--flight-y": `${f.to.y - f.from.y}px`,
          animationDuration: `${f.duration}ms`,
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
export type MotionHandle = {
  play: (batch: ResourceFlight[]) => void;
  clear: () => void;
};

// A token finishing should never rerender the entire board or its controls.
export function ResourceMotion({ ref }: { ref: Ref<MotionHandle> }) {
  const [flights, setFlights] = useState<ResourceFlight[]>([]);
  useImperativeHandle(
    ref,
    () => ({
      play: (batch) =>
        setFlights((current) => [...current, ...batch].slice(-24)),
      clear: () => setFlights([]),
    }),
    [],
  );
  const onFinish = (id: string) =>
    setFlights((current) => current.filter((flight) => flight.id !== id));
  return (
    <div className="resource-motion-layer" aria-hidden="true">
      {flights.map((flight) => (
        <FlightToken key={flight.id} flight={flight} onFinish={onFinish} />
      ))}
    </div>
  );
}
