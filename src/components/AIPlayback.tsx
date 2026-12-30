import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { formatAction } from "../game/action-labels.ts";
import { getDie, spaceName } from "../game/engine.ts";
import { COLOR_NAME } from "../game/data.ts";
import type { Action, Clan, Game } from "../game/types.ts";
import { ActionOption } from "./ActionOption.tsx";
import { DieFace } from "./Art.tsx";
import { Meeple } from "./Meeple.tsx";

function movement(game: Game, action: Action) {
  if (action.type === "place") {
    const die = getDie(game, action.color, action.side)!;
    return {
      source: `[data-bridge-die="${die.color}-${die.position}"]`,
      from: `${COLOR_NAME[die.color]}桥${action.side === "left" ? "左" : "右"}端 · ${die.value} 点`,
      to: spaceName(game, action.space),
      piece: <DieFace color={die.color} value={die.value} size={34} />,
    };
  }
  if (action.type === "climb") {
    return {
      source: `[data-piece-player="${game.actor}"][data-piece-index="${action.courtier}"]`,
      from: `家臣 ${action.courtier + 1} · 晋升 ${action.steps} 层`,
      to: action.room === "daimyo" ? "大名居室" : spaceName(game, action.room),
      piece: <Meeple player={game.actor} size={34} />,
    };
  }
  if (
    action.type === "gate" ||
    action.type === "garden" ||
    action.type === "warrior"
  ) {
    const [kind, from, to]: [Clan, string, string] =
      action.type === "gate"
        ? ["courtier", "派出家臣", "城门"]
        : action.type === "garden"
          ? ["gardener", "派出园丁", game.gardens[action.index].name]
          : ["warrior", "派出武士", `${game.yards[action.yard].cost} 铁演武场`];
    return {
      source: `[data-reserve="${game.actor}-${kind}"]`,
      from,
      to,
      piece: <Meeple player={game.actor} kind={kind} size={34} />,
    };
  }
  return null;
}

function center(selector: string) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const x = rect.left + rect.width / 2,
    y = rect.top + rect.height / 2;
  const clip = el.closest(".original-board-scroll")?.getBoundingClientRect();
  if (
    x < 0 ||
    y < 0 ||
    x > innerWidth ||
    y > innerHeight ||
    (clip &&
      (x < clip.left || x > clip.right || y < clip.top || y > clip.bottom))
  )
    return null;
  return { x, y };
}

function Route({
  move,
  duration,
}: {
  move: NonNullable<ReturnType<typeof movement>>;
  duration: number;
}) {
  const [path, setPath] = useState<{
    x: number;
    y: number;
    dx: number;
    dy: number;
  } | null>(null);
  useLayoutEffect(() => {
    function measure() {
      const start = center(move.source);
      const end = center('[data-ai-review="true"]');
      setPath(
        start && end
          ? { ...start, dx: end.x - start.x, dy: end.y - start.y }
          : null,
      );
    }
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [move.source]);
  if (!path) return null;
  const { x, y, dx, dy } = path;
  return createPortal(
    <div
      className="ai-route"
      aria-hidden="true"
      style={
        {
          left: x,
          top: y,
          "--dx": dx + "px",
          "--dy": dy + "px",
          "--duration": duration + "ms",
        } as CSSProperties
      }
    >
      <div
        className="ai-trail"
        style={{
          width: Math.hypot(dx, dy),
          transform: `rotate(${Math.atan2(dy, dx)}rad)`,
        }}
      />
      <span className="ai-pin">1</span>
      <span className="ai-pin destination">2</span>
      <div className="ai-moving-piece">{move.piece}</div>
    </div>,
    document.body,
  );
}

// Preview only the action returned by the worker. Commit it once, at landing.
export function AIPlayback({
  game,
  action,
  speed,
  onDone,
}: {
  game: Game;
  action: Action;
  speed: number;
  onDone: () => void;
}) {
  const move = movement(game, action);
  const option = formatAction(game, action);
  const duration = (move ? 1650 : action.type === "draft" ? 1550 : 850) / speed;
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const timer = window.setTimeout(() => done.current(), duration);
    return () => window.clearTimeout(timer);
  }, [duration, action]);
  return (
    <div className="ai-playback" role="status">
      {move ? (
        <>
          <div className="ai-stops">
            <span>1</span>
            {move.from}
            <span>2</span>
            {move.to}
          </div>
          <Route move={move} duration={duration} />
        </>
      ) : (
        <strong>{option.label}</strong>
      )}
      {["place", "gate", "choose", "domain", "castle", "pay"].includes(
        action.type,
      ) && (
        <div className="ai-symbols">
          <ActionOption game={game} option={option} />
        </div>
      )}
      {action.type !== "place" && option.detail && <p>{option.detail}</p>}
    </div>
  );
}
