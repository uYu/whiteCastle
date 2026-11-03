import { createContext, useContext, useEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import type { Action, Clan, Game, Option } from "../game/types.ts";
import type { HeldPiece } from "../game/tabletop.ts";
import { actionKey, pieceActions, pieceKey } from "../game/tabletop.ts";
import { CLAN_NAME, LABEL } from "../game/data.ts";
import { prompt } from "../game/runtime.ts";
import { Meeple } from "./Meeple.tsx";
import { EffectLine, Glyph } from "./Art.tsx";

type Tip = {
  title: string;
  detail?: string;
  image?: string;
  x: number;
  y: number;
};
type Interaction = {
  held: HeldPiece | null;
  focused: boolean;
  options: Option[];
  game: Game | null;
  enabled: boolean;
  cancel: () => void;
  perform: (action: Action, event?: React.MouseEvent<HTMLElement>) => void;
  source: (
    piece: HeldPiece,
    label: string,
    detail?: string,
  ) => Record<string, unknown>;
  target: (
    action: Action,
    label: string,
    detail?: string,
  ) => Record<string, unknown>;
  tip: (
    title: string,
    detail?: string,
    image?: string,
  ) => Record<string, unknown>;
};
const Context = createContext<Interaction | null>(null);
export function useTabletop() {
  const value = useContext(Context);
  if (!value) throw Error("缺少棋盘交互上下文");
  return value;
}
export function TabletopInteraction({
  game,
  options,
  enabled,
  diceSelected,
  onAction,
  children,
}: {
  game: Game | null;
  options: Option[];
  enabled: boolean;
  diceSelected: boolean;
  onAction: (a: Action) => void;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<{
      piece: HeldPiece;
      step: number;
    } | null>(null),
    [tip, setTip] = useState<Tip | null>(null),
    [hasPointer, setHasPointer] = useState(false);
  const held =
    enabled && selection?.step === game?.steps
      ? (selection?.piece ?? null)
      : null;
  const focused = enabled && (diceSelected || game?.phase === "resolve");
  const ghost = useRef<HTMLDivElement>(null),
    lastPointer = useRef({ x: 0, y: 0 }),
    suppressClickUntil = useRef(0),
    drag = useRef<{ x: number; y: number; wasHeld: boolean } | null>(null),
    state = useRef({ enabled, options, onAction, held });
  state.current = { enabled, options, onAction, held };
  const cancel = () => {
    setSelection(null);
    setTip(null);
    drag.current = null;
  };
  const commit = (action: Action) => {
    const latest = state.current;
    if (
      !latest.enabled ||
      !latest.options.some((o) => actionKey(o.action) === actionKey(action))
    )
      return;
    cancel();
    latest.onAction(action);
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    setSelection(null);
    setTip(null);
  }, [game?.steps, enabled]);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      lastPointer.current = { x: event.clientX, y: event.clientY };
      if (ghost.current)
        ghost.current.style.transform = `translate3d(${event.clientX + 13}px,${event.clientY + 15}px,0)`;
    };
    const up = (event: PointerEvent) => {
      const start = drag.current;
      drag.current = null;
      if (!start) return;
      const moved =
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6;
      if (moved) {
        const target = document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLElement>("[data-tabletop-drop]");
        if (target?.dataset.tabletopDrop) {
          suppressClickUntil.current = performance.now() + 350;
          commitRef.current(JSON.parse(target.dataset.tabletopDrop) as Action);
        } else if (event.pointerType !== "mouse") {
          setSelection(null);
        }
      } else if (start.wasHeld) setSelection(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    const outside = (event: PointerEvent) => {
      if ((event.target as Element).closest("dialog")) return;
      if (
        !(event.target as Element).closest(
          "[data-tabletop-source],[data-tabletop-drop],.tabletop-hold-bar,.tabletop-action-guide,.game-sidebar",
        )
      ) {
        setSelection(null);
        setTip(null);
      }
    };
    const abort = () => cancel();
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", abort);
    document.addEventListener("pointercancel", abort);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", abort);
      document.removeEventListener("pointercancel", abort);
    };
  }, []);
  const showTip = (
    element: HTMLElement,
    title: string,
    detail?: string,
    image?: string,
  ) => {
    const rect = element.getBoundingClientRect();
    setTip({
      title,
      detail,
      image,
      x: Math.min(window.innerWidth - 285, Math.max(10, rect.left)),
      y: rect.bottom + 10,
    });
  };
  const tooltip = (title: string, detail?: string, image?: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) =>
      showTip(e.currentTarget, title, detail, image),
    onMouseLeave: () => setTip(null),
    onFocus: (e: React.FocusEvent<HTMLElement>) =>
      showTip(e.currentTarget, title, detail, image),
    onBlur: () => setTip(null),
  });
  const source = (piece: HeldPiece, label: string, detail?: string) => {
    const can = enabled && pieceActions(piece, options).length > 0;
    return {
      ...tooltip(
        label,
        detail ??
          (can
            ? "点选或拖动米宝，再选择发光目的地。"
            : "当前行动不能移动这枚米宝。"),
      ),
      "data-tabletop-source": can ? pieceKey(piece) : undefined,
      "aria-label": label,
      "aria-pressed":
        can && held !== null && pieceKey(held) === pieceKey(piece),
      "aria-disabled": !can,
      onPointerDown: can
        ? (event: ReactPointerEvent<HTMLElement>) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus();
            const wasHeld = !!held && pieceKey(held) === pieceKey(piece);
            drag.current = { x: event.clientX, y: event.clientY, wasHeld };
            lastPointer.current = { x: event.clientX, y: event.clientY };
            setHasPointer(event.pointerType === "mouse");
            setTip(null);
            setSelection({ piece, step: game!.steps });
          }
        : undefined,
      onClick: can
        ? (event: React.MouseEvent<HTMLElement>) => {
            if (event.detail === 0) {
              setHasPointer(false);
              setSelection(
                held && pieceKey(held) === pieceKey(piece)
                  ? null
                  : { piece, step: game!.steps },
              );
            }
          }
        : undefined,
    };
  };
  const perform = (action: Action, event?: React.MouseEvent<HTMLElement>) => {
    if (
      event &&
      event.detail !== 0 &&
      performance.now() < suppressClickUntil.current
    )
      return;
    commit(action);
  };
  const target = (action: Action, label: string, detail?: string) => ({
    ...tooltip(label, detail),
    "data-tabletop-drop": actionKey(action),
    "aria-label": label,
    onClick: (event: React.MouseEvent<HTMLElement>) => perform(action, event),
  });
  function dockAction(resource: string): Action | undefined {
    if (!game || !enabled) return;
    const task = game.pending[0];
    if (
      task?.kind === "resource" &&
      ["food", "iron", "pearl"].includes(resource)
    )
      return options.find(
        (o) => o.action.type === "resource" && o.action.resource === resource,
      )?.action;
    if (task?.kind === "pay" && task.resource === resource)
      return options.find((o) => o.action.type === "pay")?.action;
    if (task?.kind === "influence" && resource === "seal")
      return options.find((o) => o.action.type === "pay")?.action;
    if (task?.kind === "group" || task?.kind === "choice") {
      const index = task.effects.findIndex(
        (effect) => effect.kind === "gain" && effect.resource === resource,
      );
      return options.find(
        (o) => o.action.type === "choose" && o.action.index === index,
      )?.action;
    }
  }
  const value: Interaction = {
    held,
    focused,
    options,
    game,
    enabled,
    cancel,
    perform,
    source,
    target,
    tip: tooltip,
  };
  return (
    <Context.Provider value={value}>
      {children}
      {enabled && game && ["turn", "resolve"].includes(game.phase) && (
        <ActionGuide diceSelected={diceSelected} />
      )}
      {held && (
        <div
          className="tabletop-held-ghost"
          ref={ghost}
          aria-hidden="true"
          style={{
            transform: `translate3d(${lastPointer.current.x + 13}px,${lastPointer.current.y + 15}px,0)`,
            display: hasPointer ? "flex" : "none",
          }}
        >
          <Meeple kind={held.kind} player={game!.actor} size={40} />
          <span>
            {CLAN_NAME[held.kind]}
            <small>点击目的地放下 · Esc 取消</small>
          </span>
        </div>
      )}
      {tip && (
        <div
          className={`tabletop-tooltip ${tip.image ? "has-image" : ""}`}
          role="tooltip"
          style={
            {
              left: tip.x,
              top: Math.min(
                tip.y,
                window.innerHeight - (tip.image ? 320 : 100),
              ),
              maxHeight: "70vh",
            } as CSSProperties
          }
        >
          {tip.image && !held && <img src={tip.image} alt="" />}
          <div>
            <strong>{tip.title}</strong>
            {tip.detail && <p>{tip.detail}</p>}
          </div>
        </div>
      )}
      {focused && game && (
        <div className="tabletop-resource-dock">
          <span className="dock-player">{game.players[game.actor].name}</span>
          {(["food", "iron", "pearl", "coin", "seal"] as const).map(
            (resource) => (
              <button
                key={resource}
                className={dockAction(resource) ? "is-resource-choice" : ""}
                {...(dockAction(resource)
                  ? target(dockAction(resource)!, `选择${LABEL[resource]}`)
                  : tooltip(
                      LABEL[resource],
                      `当前 ${game.players[game.actor][resource]}`,
                    ))}
                data-resource-motion-target={`${game.actor}-${resource}`}
                title={LABEL[resource]}
              >
                <Glyph kind={resource} size={23} />
                <b key={game.players[game.actor][resource]}>
                  {game.players[game.actor][resource]}
                </b>
              </button>
            ),
          )}
        </div>
      )}
    </Context.Provider>
  );
}

function ActionGuide({ diceSelected }: { diceSelected: boolean }) {
  const table = useTabletop();
  const game = table.game!;
  const task = game.pending[0];
  const resolving = game.phase === "resolve";
  const choices = resolving
    ? table.options.filter((o) =>
        ["choose", "pay", "resource", "stop"].includes(o.action.type),
      )
    : [];
  const instruction = table.held
    ? `已拿起${CLAN_NAME[table.held.kind]}，点击或拖到发光目的地；Esc 可放回。`
    : !resolving
      ? diceSelected
        ? "第二步：点击发光骰位放置，旁边会显示要交或获得的钱币。"
        : "第一步：点选任意桥的左端或右端骰子。左端还能触发灯笼奖励。"
      : task?.kind === "group"
        ? `还有 ${task.effects.length} 项待结算，直接点击下方奖励选择顺序。`
        : task?.kind === "choice"
          ? "从下方选择一项奖励。完成后会自动进入下一步。"
          : task?.kind === "court"
            ? "先拿起待命区或城内的家臣，再点击发光目的地；谒见和晋升各至多一次。"
            : task?.kind === "gardener" || task?.kind === "warrior"
              ? `拿起待命${CLAN_NAME[task.kind]}，再点发光位置放下，费用会自动结算。`
              : task?.kind === "influence"
                ? "点击前进；跨越季节关卡时需要支付印章，也可以停止。"
                : task?.kind === "pay"
                  ? "选择支付继续，或跳过当前效果。"
                  : task?.kind === "resource"
                    ? "点击下方资源领取，资源最多储存 7 个。"
                    : "点击版图上的发光选项；本步骤完成后会自动继续。";
  const locate = () => {
    const selector = table.held
      ? ".meeple-room-target,[data-tabletop-drop]"
      : resolving
        ? ".tabletop-hold-bar,.on-table-chain-choices,.can-pick,[data-tabletop-drop]"
        : diceSelected
          ? ".can-place"
          : ".physical-bridge-die:not(:disabled)";
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(selector),
    );
    const target = candidates.find(
      (el) =>
        !el.closest(".tabletop-action-guide,.tabletop-resource-dock") &&
        el.getBoundingClientRect().width > 0,
    );
    if (!target) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    target.scrollIntoView({
      block: "center",
      behavior: reduced ? "instant" : "smooth",
    });
    if (!reduced)
      target.animate(
        [
          { outline: "4px solid #f4c665", outlineOffset: "6px" },
          { outline: "0px solid transparent", outlineOffset: "14px" },
        ],
        { duration: 1400, iterations: 2 },
      );
  };
  return (
    <aside className="tabletop-action-guide" aria-label="当前行动引导">
      <div
        className="action-guide-heading"
        aria-live="polite"
        aria-atomic="true"
      >
        <span className="action-guide-step">
          {resolving
            ? "③ 连锁结算"
            : diceSelected
              ? "② 放置骰子"
              : "① 选择骰子"}
        </span>
        <strong>{resolving ? prompt(game) : "现在做什么"}</strong>
        <p>{instruction}</p>
      </div>
      {!!choices.length && (
        <div className="action-guide-choices">
          {choices.map((option) => (
            <button
              key={actionKey(option.action)}
              className={option.action.type === "stop" ? "guide-skip" : ""}
              {...table.target(option.action, option.label, option.detail)}
            >
              {option.action.type === "choose" &&
              (task?.kind === "group" || task?.kind === "choice") ? (
                <EffectLine effect={task.effects[option.action.index]} />
              ) : (
                option.label
              )}
            </button>
          ))}
        </div>
      )}
      <div className="action-guide-footer">
        <span>引导和选项会随行动更新</span>
        <button onClick={locate}>
          定位版图上的{table.held ? "目的地" : "行动位置"} ↑
        </button>
        {table.held && <button onClick={table.cancel}>放回 · Esc</button>}
      </div>
    </aside>
  );
}
export function ReservePieces() {
  const tabletop = useTabletop();
  if (!tabletop.game || !tabletop.enabled) return null;
  const kinds: Clan[] = ["courtier", "gardener", "warrior"];
  const available = kinds.filter(
    (kind) => pieceActions({ kind, index: null }, tabletop.options).length > 0,
  );
  if (!available.length && !tabletop.held) return null;
  return (
    <div className="tabletop-hold-bar">
      {available.map((kind) => (
        <button
          key={kind}
          {...tabletop.source(
            { kind, index: null },
            `拿起待命${CLAN_NAME[kind]}`,
          )}
          className={`reserve-pick ${tabletop.held?.kind === kind && tabletop.held.index === null ? "is-held" : ""}`}
        >
          <Meeple player={tabletop.game!.actor} kind={kind} size={25} />
          <span>拿起{CLAN_NAME[kind]}</span>
        </button>
      ))}
      <span>
        {tabletop.held
          ? "点击发光目的地放下米宝"
          : "点选米宝或直接拖到目标位置"}
      </span>
      {tabletop.held && (
        <button className="cancel-pick" onClick={tabletop.cancel}>
          放回 · Esc
        </button>
      )}
    </div>
  );
}
