import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import type { Action, BlockedCost, Card, Color, Game, Option } from "../game/types.ts";
import { blockedGuidance } from "../game/action-labels.ts";
import { cardRowBounds } from "../game/card-layout.ts";
import { DieFace } from "./Art.tsx";
import type { HeldPiece } from "../game/tabletop.ts";
import { actionKey, pieceActions, pieceKey, printedPayment } from "../game/tabletop.ts";
import { CLAN_NAME } from "../game/data.ts";
import { prompt } from "../game/runtime.ts";
import { Meeple } from "./Meeple.tsx";
import { ActionOption } from "./ActionOption.tsx";

type RoomPreview = { card: Card; colors: Color[]; row?: number };
type Tip = {
  title: string;
  detail?: string;
  image?: string;
  beside?: boolean;
  right?: boolean;
  room?: RoomPreview;
  x: number;
  y: number;
};
type PieceDrag = {
  pointerId: number;
  x: number;
  y: number;
  wasHeld: boolean;
  moved: boolean;
  actions: Map<string, Action>;
  over: HTMLElement | null;
};

// Pointer capture keeps the gesture on its source. Resolve the actual drop
// under the pointer against this piece's actions, including sidebar choices.
function dropAt(event: PointerEvent, drag: PieceDrag) {
  const target = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>("[data-tabletop-drop]");
  const action = target && drag.actions.get(target.dataset.tabletopDrop!);
  return target && action ? { target, action } : null;
}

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
    image?: string,
    room?: RoomPreview,
  ) => Record<string, unknown>;
  tip: (
    title: string,
    detail?: string,
    image?: string,
    room?: RoomPreview,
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
  blockedCosts,
  enabled,
  diceSelected,
  resetToken,
  actionHost,
  onAction,
  children,
}: {
  game: Game | null;
  options: Option[];
  blockedCosts?: BlockedCost[];
  enabled: boolean;
  diceSelected: boolean;
  resetToken?: number;
  actionHost?: HTMLElement | null;
  onAction: (a: Action) => void;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<{
      piece: HeldPiece;
      step: number;
    } | null>(null),
    [tip, setTip] = useState<Tip | null>(null);
  const held =
    enabled && selection?.step === game?.steps
      ? (selection?.piece ?? null)
      : null;
  const focused = enabled && (diceSelected || game?.phase === "resolve");
  const ghost = useRef<HTMLDivElement>(null),
    drag = useRef<PieceDrag | null>(null),
    state = useRef({ enabled, options, onAction, held });
  state.current = { enabled, options, onAction, held };
  const endDrag = () => {
    drag.current?.over?.removeAttribute("data-drop-ready");
    drag.current = null;
    if (ghost.current) ghost.current.hidden = true;
  };
  const cancel = () => {
    endDrag();
    setSelection(null);
    setTip(null);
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
    cancel();
  }, [game?.steps, enabled, resetToken]);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const active = drag.current;
      if (!active || active.pointerId !== event.pointerId) return;
      if (!active.moved) {
        if (Math.hypot(event.clientX - active.x, event.clientY - active.y) <= 6)
          return;
        active.moved = true;
      }
      const target = dropAt(event, active)?.target ?? null;
      if (active.over !== target) {
        active.over?.removeAttribute("data-drop-ready");
        active.over = target;
        if (target) target.dataset.dropReady = "true";
        if (target?.dataset.previewImage)
          showTip(
            target,
            target.getAttribute("aria-label") ?? "",
            target.dataset.previewDetail,
            target.dataset.previewImage,
          );
        else setTip(null);
      }
      // Room and gate buttons render their own snapped piece above the cost.
      // Elsewhere only update the transform, without rerendering the board.
      if (ghost.current) {
        ghost.current.hidden = !!target?.matches(
          ".meeple-room-target,.meeple-gate-target",
        );
        ghost.current.style.transform = `translate3d(${event.clientX}px,${event.clientY}px,0) translate(-50%,-50%)`;
      }
    };
    const up = (event: PointerEvent) => {
      const active = drag.current;
      if (!active || active.pointerId !== event.pointerId) return;
      const moved =
        active.moved ||
        Math.hypot(event.clientX - active.x, event.clientY - active.y) > 6;
      const drop = moved && dropAt(event, active);
      endDrag();
      if (drop) commitRef.current(drop.action);
      else if (moved || active.wasHeld) cancel();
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
    const interrupted = (event: PointerEvent) => {
      if (drag.current?.pointerId === event.pointerId) cancel();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", abort);
    document.addEventListener("pointercancel", interrupted);
    document.addEventListener("lostpointercapture", interrupted);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", abort);
      document.removeEventListener("pointercancel", interrupted);
      document.removeEventListener("lostpointercapture", interrupted);
      endDrag();
    };
  }, []);
  function showTip(
    element: HTMLElement,
    title: string,
    detail?: string,
    image?: string,
    room?: RoomPreview,
  ) {
    const rect = element.getBoundingClientRect();
    // Keep the preview to the left of the choices, including while dragging.
    const climb = element.closest("[data-climb], .meeple-room-target");
    const anchor = climb
      ? climb
          .closest(".original-board-stage")
          ?.querySelector(".physical-room-card .original-die-tiles")
      : element.closest(".draft-pair");
    if (state.current.held && !climb) image = undefined;
    const boardCard = image && element.closest(".physical-room-card, .physical-garden, .physical-daimyo");
    if (boardCard && !climb) {
      const face = boardCard.getBoundingClientRect();
      const edge = boardCard.querySelector(".original-die-tiles")?.getBoundingClientRect().left ?? face.left;
      const right = edge < 350 && window.innerWidth - face.right > edge;
      setTip({
        title, detail, image, room, beside: true, right,
        x: right ? face.right + 12 : edge - 12,
        y: face.top + face.height / 2,
      });
      return;
    }
    const left = image && anchor ? anchor.getBoundingClientRect().left : 0;
    const beside = left >= 185;
    setTip({
      title,
      detail,
      image,
      room: image ? room : undefined,
      beside,
      x: beside
        ? left - 20
        : Math.min(window.innerWidth - 285, Math.max(10, rect.left)),
      y: beside ? rect.top + rect.height / 2 : rect.bottom + 10,
    });
  }
  const tooltip = (title: string, detail?: string, image?: string, room?: RoomPreview) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) =>
      showTip(e.currentTarget, title, detail, image, room),
    onMouseLeave: () => setTip(null),
    onFocus: (e: React.FocusEvent<HTMLElement>) =>
      showTip(e.currentTarget, title, detail, image, room),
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
            if (event.button !== 0 || !event.isPrimary || drag.current) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            event.currentTarget.focus({ preventScroll: true });
            drag.current = {
              pointerId: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              wasHeld: !!held && pieceKey(held) === pieceKey(piece),
              actions: new Map(
                pieceActions(piece, options).map((action) => [
                  actionKey(action),
                  action,
                ]),
              ),
              moved: false,
              over: null,
            };
            setTip(null);
            setSelection({ piece, step: game!.steps });
          }
        : undefined,
      onClick: can
        ? (event: React.MouseEvent<HTMLElement>) => {
            if (event.detail === 0) {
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
  const perform = (action: Action) => commit(action);
  const target = (
    action: Action,
    label: string,
    detail?: string,
    image?: string,
    room?: RoomPreview,
  ) => ({
    ...tooltip(label, detail, image, room),
    "data-tabletop-drop": actionKey(action),
    "data-preview-image": image,
    "data-preview-detail": image ? detail : undefined,
    "aria-label": label,
    onClick: () => perform(action),
  });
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
      {enabled &&
        game &&
        actionHost &&
        ["turn", "resolve"].includes(game.phase) &&
        createPortal(<ActionGuide diceSelected={diceSelected} blockedCosts={blockedCosts} />, actionHost)}
      {held && (
        <div
          className="tabletop-held-ghost"
          ref={ghost}
          hidden
          aria-hidden="true"
        >
          <Meeple kind={held.kind} player={game!.actor} size={30} />
        </div>
      )}
      {tip && (
        <div
          className={`tabletop-tooltip ${tip.image ? "has-image" : ""}`}
          role="tooltip"
          data-beside={tip.beside || undefined}
          data-right={tip.right || undefined}
          data-room={tip.room ? true : undefined}
          style={
            {
              left: tip.x,
              maxWidth: tip.beside ? (tip.right ? window.innerWidth - tip.x : tip.x) - 10 : undefined,
              top: tip.beside
                ? `clamp(36dvh, ${tip.y}px, 64dvh)`
                : Math.min(tip.y, window.innerHeight - (tip.image ? 320 : 100)),
              maxHeight: "70vh",
            } as CSSProperties
          }
        >
          {tip.image && tip.room ? (
            <RoomMagnifier image={tip.image} room={tip.room} />
          ) : tip.image && <img src={tip.image} alt="" />}
          <div>
            <strong>{tip.room?.card.name ?? tip.title}</strong>
            {tip.detail && <p>{tip.detail}</p>}
          </div>
        </div>
      )}
    </Context.Provider>
  );
}

function RoomMagnifier({ image, room }: { image: string; room: RoomPreview }) {
  return (
    <div className="room-magnifier">
      <img src={image} alt={room.card.name} />
      {room.colors.map((color, row) => {
        const { top, height } = cardRowBounds(room.card, row);
        return (
          <span key={row} data-active={room.row === row || undefined}
            style={{ top: `${top}%`, height: `${height}%` }}>
            <DieFace color={color} value={1} size={32} />
          </span>
        );
      })}
    </div>
  );
}

function ActionGuide({ diceSelected, blockedCosts }: { diceSelected: boolean; blockedCosts?: BlockedCost[] }) {
  const table = useTabletop();
  const game = table.game!;
  const task = game.pending[0];
  const resolving = game.phase === "resolve";
  const choices = resolving
    ? table.options.filter((o) => o.action.type !== "trade")
    : [];
  const instruction = table.held
    ? table.held.kind === "courtier" && table.held.index === null
      ? "将家臣放到发光的城门，按 Esc 可放回。"
      : `已选中${CLAN_NAME[table.held.kind]}，点击发光位置或拖到那里松手。Esc 放回。`
    : !resolving
      ? diceSelected
        ? "第二步：点击发光骰位放置，旁边会显示要交或获得的钱币。"
        : "第一步：点选任意桥的左端或右端骰子。左端还能触发灯笼奖励。"
      : choices.some(({ action }) => printedPayment(game, action))
        ? "点选付费行动时，会按牌面扣除费用。"
      : task?.kind === "group"
        ? task.effects.length === 1
          ? "点击下方牌面图标，领取最后一项奖励。"
          : `还有 ${task.effects.length} 项待结算，直接点击下方奖励选择顺序。`
        : task?.kind === "choice"
          ? task.room !== undefined
            ? "点击原牌上发光的浅色行。奖励结算完成后，再翻出房间的新牌。"
            : "从下方选择一项奖励。完成后会自动进入下一步。"
          : task?.kind === "court"
            ? choices.some(({ action }) => action.type === "climb")
              ? "点击发光的房间牌晋升，或将家臣拖到牌上。"
              : "点击下方选项，或在版图上拖动家臣。"
            : task?.kind === "gardener" || task?.kind === "warrior"
              ? `点选位置派出${CLAN_NAME[task.kind]}，费用自动结算。`
              : task?.kind === "influence"
                ? "过关需要印章。停止只结束本次前进，其他奖励会继续结算。"
                : task?.kind === "pay"
                  ? "选择支付继续，或跳过当前效果。"
                  : task?.kind === "resource"
                    ? "点击下方资源领取，资源最多储存 7 个。"
                    : "点击版图上的发光选项；本步骤完成后会自动继续。";
  const shortChoices = choices.every(({ action }) =>
    ["garden", "warrior", "resource", "stop"].includes(action.type),
  );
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
        <strong>
          {resolving
            ? blockedCosts ? prompt(game).split(" · ")[0] + " · 暂时无法执行" : prompt(game)
            : diceSelected
              ? "选择发光的骰位放置"
              : "从桥的两端拿取一枚骰子"}
        </strong>
        {blockedCosts
          ? blockedGuidance(game, blockedCosts).map(line => <p key={line}>{line}</p>)
          : <p>{instruction}</p>}
      </div>
      <ReservePieces />
      {!!choices.length && (
        <div
          className={`action-guide-choices ${shortChoices ? "short-choices" : ""} ${choices.some((option) => option.action.type === "climb") ? "has-climb-cards" : ""}`}
        >
          {choices.map((option) => (
            <button
              key={actionKey(option.action)}
              className={
                option.action.type === "stop"
                  ? "guide-skip"
                  : option.action.type === "climb"
                    ? "guide-climb-card"
                    : ""
              }
              {...table.target(option.action, option.label, option.detail)}
            >
              <ActionOption game={game} option={option} />
            </button>
          ))}
        </div>
      )}
      {!blockedCosts && <div className="action-guide-footer">
        <span>引导和选项会随行动更新</span>
        <button onClick={locate}>
          定位版图上的{table.held ? "目的地" : "行动位置"} ↑
        </button>
        {table.held && <button onClick={table.cancel}>放回 · Esc</button>}
      </div>}
    </aside>
  );
}
export function ReservePieces() {
  const tabletop = useTabletop();
  if (!tabletop.game || !tabletop.enabled) return null;
  // The gate has a direct action. Courtiers can still be dragged from the domain.
  const kinds = ["gardener", "warrior"] as const;
  const available = kinds.filter(
    (kind) => pieceActions({ kind, index: null }, tabletop.options).length > 0,
  );
  if (!available.length) return null;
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
