import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Maximize2, Minus, Plus, Search } from "lucide-react";
import type { Action, Card, Clan, Color, Effect, Game } from "../game/types.ts";
import {
  COLORS,
  COLOR_NAME,
  CLAN_NAME,
  LABEL,
  describe,
} from "../game/data.ts";
import {
  getDie,
  placementReason,
  spaceName,
  spaceValue,
} from "../game/runtime.ts";
import {
  art,
  artAspect,
  cardArt,
  gardenArt,
  startingBack,
  actionBack,
} from "../game/art.ts";
import { DieFace, Glyph } from "./Art.tsx";
import { useTabletop } from "./TabletopInteraction.tsx";
import { reviewCardRows } from "../game/action-review.ts";
import { cardRowBounds } from "../game/card-layout.ts";
import { lanternHistory, pieceActions, roomClimbs, roomRowActions } from "../game/tabletop.ts";
import { yardFaceFor } from "../game/yards.ts";
export type Inspection = {
  title: string;
  image: string;
  description?: string;
  effects?: Effect[];
};
const at = (
  left: number,
  top: number,
  width?: number,
  height?: number,
): CSSProperties => ({
  left: `${left}%`,
  top: `${top}%`,
  ...(width ? { width: `${width}%` } : {}),
  ...(height ? { height: `${height}%` } : {}),
});
import { BoardLandscape, landscape } from "./BoardLandscape.tsx";
import { Meeple } from "./Meeple.tsx";
export { Meeple } from "./Meeple.tsx";
function OriginalLanternBack({ name }: { name: string }) {
  const ratio = artAspect(name);
  return (
    <svg
      className="original-lantern-back"
      viewBox={`0 0 1 ${ratio}`}
      style={{ aspectRatio: 1 / ratio }}
      aria-hidden="true"
    >
      <image
        href={art(name)}
        width={ratio}
        height="1"
        transform={`translate(0 ${ratio}) rotate(-90)`}
      />
    </svg>
  );
}
function PieceGroup({
  counts,
  kind = "courtier",
}: {
  counts: number[];
  kind?: Clan;
}) {
  return (
    <span className="physical-piece-group">
      {counts.flatMap((count, player) =>
        Array.from({ length: count }, (_, i) => (
          <Meeple key={`${player}-${i}`} player={player} kind={kind} />
        )),
      )}
    </span>
  );
}
export function OriginalCard({
  card,
  colors,
  compact = false,
  climbTarget,
  onInspect,
  rowActions = [],
  activeRows = [],
  reviewRows = [],
}: {
  card: Card;
  colors?: Color[];
  compact?: boolean;
  climbTarget?: Record<string, unknown>;
  onInspect?: (i: Inspection) => void;
  rowActions?: { row: number; action: Action; label: string }[];
  activeRows?: number[];
  reviewRows?: number[];
}) {
  const table = useTabletop();
  const preview = colors ? { card, colors } : undefined;
  const hasRows =
    activeRows.length > 0 || rowActions.length > 0 || reviewRows.length > 0;
  return (
    <div
      className={`original-card ${compact ? "compact" : ""} card-${card.tier} ${hasRows ? "has-row-focus" : ""}`}
      style={{
        aspectRatio:
          card.tier === 0
            ? artAspect(card.id.replace("start-", "start-action-"))
            : artAspect(
                card.id.replace(/^s/, "steward-").replace(/^d/, "diplomat-"),
              ),
      }}
    >
      <button
        className="original-card-image"
        {...table.tip(
          card.name,
          card.rows.map(describe).join("；"),
          cardArt(card.id),
          preview,
        )}
        title={preview ? undefined : `${card.name} · 点击放大`}
        onClick={() =>
          onInspect?.({
            title: card.name,
            image: cardArt(card.id),
            effects: card.rows,
            description: `${card.tier === 0 ? "起始行动卡" : card.tier === 1 ? "执事 · 第一层" : "外交官 · 第二层"}。翻入灯笼区后：${describe(card.lantern)}`,
          })
        }
        aria-label={`${card.name}，${card.rows.map(describe).join("；")}，点击放大`}
        {...climbTarget}
      >
        <img src={cardArt(card.id)} alt={card.name} draggable={false} />
        {onInspect && !climbTarget && <Search className="card-magnify" size={13} />}
      </button>
      {hasRows &&
        card.rows.map((effect, row) => {
          const active =
            reviewRows.includes(row) ||
            activeRows.includes(row) ||
            rowActions.some((target) => target.row === row);
          const { top, height } = cardRowBounds(card, row);
          const action = rowActions.find((target) => target.row === row);
          return active ? (
            <button
              key={row}
              className={`original-row-target ${action ? "clickable-row" : ""}`}
              style={{ top: `${top}%`, height: `${height}%` }}
              {...(action
                ? table.target(action.action, action.label, describe(effect), cardArt(card.id), preview && { ...preview, row })
                : table.tip("本次骰子触发此行", describe(effect), cardArt(card.id), preview && { ...preview, row }))}
              disabled={!action}
              data-row={row}
              data-ai-review={reviewRows.includes(row) ? "true" : undefined}
              aria-label={
                reviewRows.includes(row)
                  ? `AI 刚刚触发：${card.name}第 ${row + 1} 行，${describe(effect)}`
                  : action?.label
              }
            >
              <img
                src={cardArt(card.id)}
                alt=""
                style={{
                  height: `${10000 / height}%`,
                  top: `${(-top * 100) / height}%`,
                }}
              />
              <span className="row-focus-outline" />
            </button>
          ) : null;
        })}
      {colors && (
        <div className={`original-die-tiles tiles-${card.tier}`}>
          {colors.map((c, i) => (
            <span
              key={i}
              {...table.tip(`${COLOR_NAME[c]}骰标`, describe(card.rows[i]), cardArt(card.id), { card, colors, row: i })}
              style={
                card.tier === 2
                  ? {
                      top: `${cardRowBounds(card, i).top + cardRowBounds(card, i).height / 2}%`,
                    }
                  : undefined
              }
              className={`original-die-tile ${c} ${reviewRows.includes(i) || activeRows.includes(i) || rowActions.some((row) => row.row === i) ? "tile-active" : ""}`}
            >
              <DieFace color={c} value={1} size={18} />
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
function CourtPieces({
  game: s,
  room,
  playable,
}: {
  game: Game;
  room: string;
  playable: boolean;
}) {
  const table = useTabletop();
  return (
    <span className="physical-piece-group interactive-courtiers">
      {s.players.flatMap((player, owner) =>
        player.courtiers
          .map((courtier, index) => {
            if (courtier.room !== room) return null;
            const piece = { kind: "courtier" as const, index },
              can =
                owner === s.actor &&
                playable &&
                pieceActions(piece, table.options).length > 0,
              isHeld =
                can &&
                table.held?.kind === "courtier" &&
                table.held.index === index;
            return (
              <button
                key={`${owner}-${index}`}
                className={`physical-person ${can ? "can-pick" : ""} ${isHeld ? "is-held" : ""}`}
                data-piece-player={owner}
                data-piece-index={index}
                {...(can
                  ? table.source(
                      piece,
                      `${player.name}家臣 ${index + 1}`,
                      `位于${courtier.floor === 0 ? "城门" : `${courtier.floor}层`}，点选后选择发光房间晋升。`,
                    )
                  : table.tip(
                      `${player.name} · 家臣 ${index + 1}`,
                      `${courtier.floor === 0 ? "城门" : `${courtier.floor}层`}；当前不能移动。`,
                    ))}
              >
                <Meeple player={owner} kind="courtier" size={28} />
              </button>
            );
          })
          .filter(Boolean),
      )}
    </span>
  );
}

export function OriginalBoard({
  game: s,
  reviewAction,
  reviewBefore,
  selected,
  playable,
  onSelect,
  onAction,
  onChooseCourtier,
  onInspect,
}: {
  game: Game;
  reviewAction?: Action;
  reviewBefore?: Game;
  selected: { color: Color; side: "left" | "right" } | null;
  playable: boolean;
  onSelect: (selection: { color: Color; side: "left" | "right" }) => void;
  onAction: (a: Action) => void;
  onChooseCourtier: (room: string) => void;
  onInspect: (i: Inspection) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const table = useTabletop();
  const focused = table.focused;
  const review =
    reviewBefore && reviewAction
      ? reviewCardRows(reviewBefore, reviewAction)
      : null;
  const options = table.options;
  const currentActions = table.held ? pieceActions(table.held, options) : [];
  function climbTarget(id: string, name: string, image: string, preview?: { card: Card; colors: Color[] }) {
    if (!playable) return;
    const choices = roomClimbs(options, id, table.held);
    if (!choices.length) return;
    if (choices.length === 1) {
      const { action, label, detail } = choices[0];
      return table.target(action, label, detail, image, preview);
    }
    return {
      ...table.tip(name, "点击牌面选择要晋升的家臣。", image, preview),
      "aria-label": `晋升至${name}，选择家臣`,
      onClick: () => onChooseCourtier(id),
    };
  }
  const daimyoTarget = climbTarget("daimyo", "大名居室", art(`daimyo-${s.daimyo.id}`));
  const matchingRows = (room: number) =>
    playable ? roomRowActions(s, room, options) : [];
  const find = (type: Action["type"], key: string, value: number) =>
    options.find(
      (o) =>
        o.action.type === type &&
        (o.action as unknown as Record<string, unknown>)[key] === value,
    );
  const { track, bridges, upper, middle, lower, foot } = landscape;
  const roomCards = [
    { floor: lower, x: 678, y: 562, die: 584, width: 118 },
    { floor: lower, x: 1030, y: 562, die: 936, width: 118 },
    { floor: lower, x: 1382, y: 562, die: 1288, width: 118 },
    { floor: middle, x: 748, y: 383, die: 654, width: 112 },
    { floor: middle, x: 1100, y: 383, die: 1006, width: 112 },
  ];
  const slots = [
    ...roomCards.map(({floor, die, y}, i) => ({
      id: "room" + i, style: floor.at(die, y + 81, 70),
    })),
    { id: "well", style: foot.at(448, 805, 68) },
    { id: "outside0", style: foot.at(1336, 819, 68) },
    { id: "outside1", style: foot.at(1506, 819, 68) },
  ];
  const destinationRooms = s.rooms.map((room, i) => {
    const { x, y, floor, width } = roomCards[i];
    return {
      id: room.id, name: room.name, image: cardArt(room.card.id),
      style: floor.at(x + width + 5, y + 6, 70, 148),
    };
  });
  destinationRooms.push({
    id: "daimyo", name: "大名居室", image: art(`daimyo-${s.daimyo.id}`),
    style: upper.at(936, 233, 156, 113),
  });
  const influenceX = [
    18.5, 21.9, 24.6, 27.3, 30, 32.7, 39.4, 42.1, 44.8, 47.5, 50.1, 56.9, 59.6,
    62.3, 65, 71.5, 74.2, 76.9, 79.6, 82.3, 85,
  ];
  function renderSlot({ id, style }: { id: string; style: CSSProperties }) {
    const placed = s.occupied[id],
      reason = selected
        ? placementReason(s, selected.color, selected.side, id)
        : null,
      enabled = playable && s.phase === "turn" && selected && !reason;
    const diff = selected
      ? getDie(s, selected.color, selected.side)!.value - spaceValue(id)
      : 0;
    return (
      <button
        key={id}
        className={`physical-slot ${enabled ? "can-place" : ""} ${placed ? "has-die" : ""}`}
        data-motion-anchor={id}
        data-ai-review={
          reviewAction?.type === "place" && reviewAction.space === id
            ? "true"
            : undefined
        }
        style={style}
        disabled={!enabled}
        onClick={() =>
          selected && onAction({ type: "place", ...selected, space: id })
        }
        aria-label={`${spaceName(s, id)}，基准 ${spaceValue(id)}${selected ? (reason ? "，" + reason : `，${diff >= 0 ? "获得" : "支付"} ${Math.abs(diff)} 钱币`) : ""}`}
        title={
          selected
            ? (reason ?? `放骰：${diff >= 0 ? "+" : ""}${diff} 钱币`)
            : spaceName(s, id)
        }
      >
        {placed && (
          <DieFace value={placed.value} color={placed.color} size={40} />
        )}
        {enabled && (
          <span className={`physical-difference ${diff < 0 ? "negative" : ""}`}>
            {diff >= 0 ? "+" : ""}
            {diff}
            <Glyph kind="coin" size={13} />
          </span>
        )}
      </button>
    );
  }
  return (
    <section
      className={`original-table ${focused ? "interaction-focus" : ""} ${table.held ? "holding-piece" : ""}`}
      aria-label="姬路城主版图"
    >
      <div className="original-table-toolbar">
        <span>
          <i className="green-dot" />
          姬路城 · 主版图
        </span>
        <div>
          <button
            aria-label="缩小版图"
            disabled={zoom === 1}
            onClick={() => setZoom(Math.max(1, zoom - 0.25))}
          >
            <Minus size={13} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button
            aria-label="放大版图"
            disabled={zoom >= 2}
            onClick={() => setZoom(Math.min(2, zoom + 0.25))}
          >
            <Plus size={13} />
          </button>
          <button aria-label="适应版图" onClick={() => setZoom(1)}>
            <Maximize2 size={13} />
          </button>
          <button
            className="board-view-art"
            onClick={() =>
              onInspect({
                title: "姬路城 · 原版主版图",
                image: art("board-main"),
                description:
                  "左侧三桥与庭园，中间三层城楼，右侧演武场，下方御菊井、城门与城外行动。版图美术：Joan Guardiet / Devir。",
              })
            }
          >
            查看大图
          </button>
        </div>
      </div>
      <div className={`original-board-scroll ${zoom > 1 ? "is-zoomed" : ""}`}>
        <div
          className="original-board-stage"
          style={{ width: `${zoom * 100}%` }}
        >
          <BoardLandscape />
          {focused && <div className="tabletop-shade" aria-hidden="true" />}
          {destinationRooms.map((destination) => {
            const action = currentActions.find(
              (a) => a.type === "climb" && a.room === destination.id,
            );
            if (!action || action.type !== "climb") return null;
            return (
              <button
                key={destination.id}
                className="meeple-room-target"
                style={destination.style}
                {...table.target(
                  action,
                  `放下家臣至${destination.name}`,
                  `晋升 ${action.steps} 层，支付 ${action.steps === 1 ? 2 : 5} 珍珠母`,
                  destination.image,
                )}
                data-motion-anchor={destination.id}
              >
                <Meeple player={s.actor} />
                <span>
                  {destination.name}
                  <small>{action.steps === 1 ? 2 : 5} 珍珠母</small>
                </span>
              </button>
            );
          })}
          {table.held?.kind === "courtier" &&
            table.held.index === null &&
            currentActions.some((a) => a.type === "gate") && (
              <button
                className="meeple-gate-target"
                style={foot.at(995, 749, 215, 109)}
                {...table.target(
                  { type: "gate" },
                  "放下家臣到城门",
                  "支付 2 钱币，之后仍可晋升一次。",
                )}
              >
                <Meeple player={s.actor} />
                <span>城门 · 2 钱币</span>
              </button>
            )}
          {s.players.map((p, i) => (
            <span
              key={`score-${i}`}
              className={`board-score-token p${i}`}
              style={track.at(
                p.point === 0
                  ? 20 + i * 21
                  : ((p.point - 1) % 40) * 40 + 20,
                19 + i * 2,
              )}
              title={`${p.name} · 已得 ${p.point} 家族分`}
            >
              <Glyph kind="point" size={20} />
              <b>{p.point}</b>
            </span>
          ))}
          {s.order.map((player, i) => (
            <span
              key={player}
              className={`order-wood-token p${player}`}
              style={track.at(50 + i * 54, 154 - i * 30)}
              title={`第 ${i + 1} 手：${s.players[player].name}`}
            >
              <Glyph kind="influence" size={20} />
            </span>
          ))}
          {s.players.map((p, i) => (
            <span
              key={`inf-${i}`}
              className={`influence-wood-token p${i}`}
              style={track.at(
                influenceX[p.influence] * 16 + i * 9,
                133 - i * 7,
              )}
              title={`${p.name}影响力 ${p.influence}`}
            >
              {p.influence}
            </span>
          ))}
          <span
            className="board-round-marker"
            style={track.at(1509, 86 + (s.round - 1) * 41)}
          >
            {["壱", "弐", "参"][s.round - 1]}
          </span>
          {COLORS.map((color, bridge) => (
            <div
              key={color}
              className={`physical-bridge ${color}`}
              style={bridges.at(50, 231 + bridge * 230, 240, 48)}
            >
              {[0, 1, 2].map((pos) => {
                const die = s.bridges[color].find((d) => d.position === pos);
                const side = pos === 0 ? "left" : "right";
                const can = !!die && getDie(s, color, side)?.id === die.id;
                return (
                  <button
                    key={pos}
                    data-bridge-die={die ? `${color}-${pos}` : undefined}
                    className={`physical-bridge-die ${selected?.color === color && selected.side === side && can ? "chosen" : ""} ${playable && s.phase === "turn" && can ? "pickable-die" : ""}`}
                    disabled={!playable || s.phase !== "turn" || !can}
                    onClick={() => onSelect({ color, side })}
                    aria-label={
                      die
                        ? `${COLOR_NAME[color]}桥${pos === 0 ? "左" : pos === 2 ? "右" : "中"}侧骰子 ${die.value}${pos === 0 ? "，灯笼奖励" : ""}`
                        : "空位"
                    }
                    title={
                      die
                        ? `${die.value} 点${pos === 0 ? " · 点亮灯笼" : ""}`
                        : "空位"
                    }
                  >
                    {die ? (
                      <DieFace color={color} value={die.value} size={40} />
                    ) : (
                      <span className="vacant-die" />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {s.gardens.map((g, index) => {
            const bridge = COLORS.indexOf(g.bridge),
              isPlant = g.type === "plant",
              option = find("garden", "index", index),
              owners = s.players.filter((p) => p.gardeners.includes(index)),
              occupancy = owners.length ? ` · 园丁：${owners.map((p) => p.name).join("、")}` : "";
            return (
              <button
                key={g.id}
                className={`physical-garden ${option && playable ? "can-deploy" : ""}`}
                style={{
                  ...bridges.at(isPlant ? 158 : 4, 307 + bridge * 230, 148),
                  aspectRatio: artAspect(
                    `garden-${g.type}-${g.id.replace(/\D/g, "")}`,
                  ),
                }}
                data-motion-anchor={`garden-${index}`}
                data-ai-review={
                  reviewAction?.type === "garden" &&
                  reviewAction.index === index
                    ? "true"
                    : undefined
                }
                {...(option && playable
                  ? table.target(
                      option.action,
                      g.name,
                      `${g.cost} 粮食；${describe(g.effect)}${occupancy}`,
                      gardenArt(g.id),
                    )
                  : table.tip(
                      g.name,
                      `${g.cost} 粮食 · 终局 ${g.points} 分${occupancy}`,
                      gardenArt(g.id),
                    ))}
                onClick={(event) =>
                  option && playable
                    ? table.perform(option.action, event)
                    : onInspect({
                        title: g.name,
                        image: gardenArt(g.id),
                        effects: [g.effect],
                        description: `${isPlant ? "植栽庭园" : "枯山水庭园"} · 放置支付 ${g.cost} 粮食，终局 ${g.points} 分。桥上留骰时在前两轮轮末触发。`,
                      })
                }
                aria-label={`${g.name}，${g.cost} 粮食，终局 ${g.points} 分，${describe(g.effect)}${occupancy}`}
              >
                <img src={gardenArt(g.id)} alt={g.name} draggable={false} />
                <PieceGroup
                  counts={s.players.map((p) =>
                    Number(p.gardeners.includes(index)),
                  )}
                  kind="gardener"
                />
              </button>
            );
          })}
          {s.rooms.map((currentRoom, i) => {
            // Keep the old face visible while its final reward animation or
            // opponent review is playing; reveal the replacement afterwards.
            const room = reviewBefore && reviewBefore.rooms[i].card.id !== currentRoom.card.id
              ? { ...currentRoom, card: reviewBefore.rooms[i].card }
              : currentRoom;
            const pos = roomCards[i];
            const target = climbTarget(room.id, room.name, cardArt(room.card.id), room);
            return (
              <div
                key={room.id}
                data-climb={target && true}
                className={`physical-room-card ${(selected && s.phase === "turn" && room.colors.includes(selected.color) && placementReason(s, selected.color, selected.side, room.id) === null) || matchingRows(i).length ? "is-actionable" : ""}`}
                style={pos.floor.at(pos.x, pos.y, pos.width)}
              >
                <OriginalCard
                  key={room.card.id}
                  card={room.card}
                  colors={room.colors}
                  climbTarget={target}
                  onInspect={onInspect}
                  rowActions={matchingRows(i)}
                  reviewRows={review?.room === i ? review.rows : []}
                  activeRows={
                    selected &&
                    s.phase === "turn" &&
                    room.colors.includes(selected.color) &&
                    placementReason(
                      s,
                      selected.color,
                      selected.side,
                      room.id,
                    ) === null
                      ? room.colors.flatMap((color, row) =>
                          color === selected.color ? [row] : [],
                        )
                      : []
                  }
                />
                <span
                  className="physical-room-members"
                  data-ai-review={
                    reviewAction?.type === "climb" &&
                    reviewAction.room === room.id
                      ? "true"
                      : undefined
                  }
                >
                  <CourtPieces game={s} room={room.id} playable={playable} />
                </span>
              </div>
            );
          })}
          <div
            data-ai-review={
              reviewAction?.type === "climb" && reviewAction.room === "daimyo"
                ? "true"
                : undefined
            }
            data-climb={daimyoTarget && true}
            className={`physical-daimyo ${options.some((option) => option.action.type === "favor") ? "is-actionable" : ""}`}
            style={upper.at(694, 199, 236, 165)}
          >
            <button
              {...table.tip("大名居室", "晋升后触发灯笼，选择空余恩惠位。", art(`daimyo-${s.daimyo.id}`))}
              onClick={() =>
                onInspect({
                  title: `大名 ${s.daimyo.id}`,
                  image: art(`daimyo-${s.daimyo.id}`),
                  effects: s.daimyo.effects,
                  description:
                    "晋升至顶层先触发灯笼，再选择一个空的恩惠位。全部被占满仍可到顶层得 10 分。",
                })
              }
              {...daimyoTarget}
            >
              <img
                src={art(`daimyo-${s.daimyo.id}`)}
                alt={`大名卡 ${s.daimyo.id}`}
              />
            </button>
            {options
              .filter((option) => option.action.type === "favor")
              .map(
                (option) =>
                  option.action.type === "favor" && (
                    <button
                      key={option.action.index}
                      className="physical-favor-choice"
                      style={{ left: `${option.action.index * 33.33}%` }}
                      {...table.target(
                        option.action,
                        option.label,
                        "占据此恩惠位并领取奖励",
                      )}
                    />
                  ),
              )}
            <div className="physical-favor-tokens">
              {s.daimyo.taken.map((player, i) => (
                <span key={i}>
                  {player !== null && <Meeple player={player} />}
                </span>
              ))}
            </div>
          </div>
          <span className="top-floor-members" style={upper.at(940, 290, 155)}>
            <PieceGroup
              counts={s.players.map((p) =>
                Math.max(
                  0,
                  p.courtiers.filter((c) => c.floor === 3).length -
                    s.daimyo.taken.filter((n) => n === s.players.indexOf(p))
                      .length,
                ),
              )}
            />
          </span>
          {slots.map(renderSlot)}
          {[
            { floor: upper, x: 1190, y: 239, yard: 2, effect: 0 },
            { floor: upper, x: 1280, y: 239, yard: 2, effect: 1 },
            { floor: upper, x: 1454, y: 239, yard: 1, effect: 0 },
            { floor: middle, x: 1406, y: 404, yard: 0, effect: 0 },
          ].map((slot) => {
            const yard = s.yards[slot.yard];
            const effect = yard.effects[slot.effect];
            const face = yardFaceFor(effect);
            return (
              face && (
                <img
                  key={`${slot.yard}-${slot.effect}`}
                  className="physical-yard-tile"
                  data-yard={slot.yard}
                  data-yard-effect={slot.effect}
                  style={slot.floor.at(slot.x, slot.y, 64, 64)}
                  src={art(face.id)}
                  alt={`${yard.cost} 铁演武场板块：${describe(effect)}`}
                />
              )
            );
          })}
          {[
            { floor: middle, x: 1337, y: 382, w: 208, h: 144 },
            { floor: upper, x: 1385, y: 211, w: 204, h: 152 },
            { floor: upper, x: 1168, y: 211, w: 201, h: 152 },
          ].map((pos, yard) => {
            const option = find("warrior", "yard", yard),
              y = s.yards[yard];
            return (
              <button
                key={yard}
                className={`physical-yard-hit ${option && playable ? "can-deploy" : ""}`}
                style={pos.floor.at(pos.x, pos.y, pos.w, pos.h)}
                data-motion-anchor={`yard-${yard}`}
                data-ai-review={
                  reviewAction?.type === "warrior" && reviewAction.yard === yard
                    ? "true"
                    : undefined
                }
                {...(option && playable
                  ? table.target(
                      option.action,
                      `${y.cost} 铁演武场`,
                      y.effects.map(describe).join("；"),
                    )
                  : table.tip(
                      `${y.cost} 铁演武场`,
                      y.effects.map(describe).join("；"),
                    ))}
                onClick={(event) =>
                  option && playable
                    ? table.perform(option.action, event)
                    : onInspect({
                        title: `${y.cost} 铁演武场`,
                        image: art("board-main"),
                        effects: y.effects,
                        description: `放置支付 ${y.cost} 铁。终局每位武士得 ${y.value} × 城内家臣数 分。`,
                      })
                }
                aria-label={`${y.cost} 铁演武场，${y.effects.map(describe).join("，")}`}
              >
                <PieceGroup
                  counts={s.players.map(
                    (p) => p.warriors.filter((n) => n === yard).length,
                  )}
                  kind="warrior"
                />
              </button>
            );
          })}
          <span
            className="physical-gate-members"
            style={foot.at(1100, 856)}
            title="城门家臣，每位终局 1 分"
            data-motion-anchor="gate"
            data-ai-review={reviewAction?.type === "gate" ? "true" : undefined}
          >
            <CourtPieces game={s} room="gate" playable={playable} />
          </span>
          {s.well.map((effect, index) => (
            <button
              key={index}
              type="button"
              className={`physical-well-tile ${playable && selected && s.phase === "turn" && !placementReason(s, selected.color, selected.side, "well") ? "well-available" : ""}`}
              style={foot.at(585, 776 + index * 47, 39)}
              aria-label={`御菊井奖励板块 ${11 + index}：${describe(effect)}`}
              {...table.tip(
                `御菊井 · ${describe(effect)}`,
                `每次执行御菊井行动，获得 1 大名印章，并领取两个板块的奖励：${s.well.map(describe).join("、")}。`,
              )}
            >
              <span
                className={`well-tile-icon icon-${effect.kind === "gain" ? effect.resource : effect.kind}`}
              >
                <Glyph
                  kind={effect.kind === "gain" ? effect.resource : effect.kind}
                  size={25}
                />
              </span>
              {"n" in effect && effect.n !== 1 && <b>{effect.n}</b>}
            </button>
          ))}
        </div>
      </div>
      <div className="original-board-hint">
        <span>点选骰子后放到发光骰位；米宝可点选或拖放，悬停查看提示。</span>
        <span>
          双人 · 不可叠骰 <small>© Devir · Joan Guardiet</small>
        </span>
      </div>
    </section>
  );
}
export function OriginalDomain({
  game: s,
  player,
  reviewBefore,
  reviewAction,
  selected,
  playable,
  onAction,
  onInspect,
  children,
}: {
  game: Game;
  player: number;
  reviewBefore?: Game;
  reviewAction?: Action;
  selected: { color: Color; side: "left" | "right" } | null;
  playable: boolean;
  onAction: (a: Action) => void;
  onInspect: (i: Inspection) => void;
  children?: ReactNode;
}) {
  const p = s.players[player];
  const review =
    reviewBefore && reviewAction
      ? reviewCardRows(reviewBefore, reviewAction)
      : null;
  const table = useTabletop(),
    history = lanternHistory(s, player);
  const task = s.pending[0];
  const lanternChoice = (effect: Effect) => {
    if (
      !table.enabled ||
      player !== s.actor ||
      task?.kind !== "group" ||
      !task.label?.startsWith("灯笼奖励")
    )
      return;
    return table.options.find(
      (option) =>
        option.action.type === "choose" &&
        JSON.stringify(task.effects[option.action.index]) ===
          JSON.stringify(effect),
    );
  };
  return (
    <div
      className={`original-domain-wrap ${table.focused ? "interaction-focus" : ""}`}
    >
      <div className="original-domain-stage">
        <img
          className="original-domain-background"
          src={art("domain-board")}
          alt="原版个人领地：印章、资源轨道、族人三行和行动卡"
        />
        {table.focused && <div className="tabletop-shade" aria-hidden="true" />}
        {Array.from({ length: p.seal }, (_, i) => (
          <span
            key={i}
            className="domain-seal-token"
            style={at(5.8 + i * 10.2, 7.7)}
          >
            <Glyph kind="seal" size={31} />
          </span>
        ))}
        {(["food", "iron", "pearl"] as const).map((r, i) => (
          <span
            key={r}
            className={`resource-wood-cube cube-${r}`}
            style={at(10.0 + i * 8.2, 81.0 - p[r] * 7.0)}
            title={`${LABEL[r]} ${p[r]}`}
            {...table.tip(
              LABEL[r],
              `当前 ${p[r]} / 7。${r === "food" ? "用于放置园丁。" : r === "iron" ? "用于放置武士。" : "用于家臣晋升。"}`,
            )}
          >
            {p[r]}
          </span>
        ))}
        {COLORS.map((color, row) => {
          const count =
              row === 0
                ? p.courtiers.length
                : row === 1
                  ? p.gardeners.length
                  : p.warriors.length,
            kind = row === 0 ? "courtier" : row === 1 ? "gardener" : "warrior";
          const id = `domain-${color}`,
            placed = s.occupied[`${player}-${id}`],
            enabled =
              player === 0 &&
              playable &&
              s.phase === "turn" &&
              selected &&
              placementReason(s, selected.color, selected.side, id) === null;
          const bonus = table.options.find(
            (option) =>
              option.action.type === "domain" && option.action.color === color,
          );
          return (
            <div key={color} className="domain-member-line">
              <button
                data-motion-anchor={player === s.actor ? id : undefined}
                data-ai-review={player === reviewBefore?.actor && reviewAction?.type === "place" && reviewAction.space === id ? "true" : undefined}
                className={`physical-domain-die ${enabled || (player === s.actor && playable && bonus) ? "can-place" : ""}`}
                {...(bonus && player === s.actor
                  ? table.target(
                      bonus.action,
                      `激活${COLOR_NAME[color]}领地行`,
                      bonus.detail,
                    )
                  : table.tip(
                      `${COLOR_NAME[color]}领地行`,
                      "同色骰子放置后获得露出的资源，再执行行动卡对应行。",
                    ))}
                style={at(38.3, 24.5 + row * 17.3, 7.5, 11.0)}
                disabled={
                  !enabled && !(bonus && player === s.actor && playable)
                }
                onClick={(event) => {
                  if (bonus && player === s.actor && playable)
                    table.perform(bonus.action, event);
                  else if (selected && enabled)
                    onAction({ type: "place", ...selected, space: id });
                }}
                aria-label={`${COLOR_NAME[color]}领地行，基准 6`}
              >
                {placed && (
                  <DieFace
                    color={placed.color}
                    value={placed.value}
                    size={44}
                  />
                )}
              </button>
              <span
                className="domain-role-tag"
                style={at(38.3, 33.1 + row * 17.3)}
              >
                {CLAN_NAME[kind]}
                <small>{5 - count} 待命</small>
              </span>
              {Array.from({ length: 5 - count }, (_, i) => (
                <button
                  data-reserve={i === 0 ? `${player}-${kind}` : undefined}
                  className={`domain-wood-member ${player === s.actor && i === 0 && playable && pieceActions({ kind, index: null }, table.options).length ? "can-pick" : ""}`}
                  {...(player === s.actor && i === 0
                    ? table.source(
                        { kind, index: null },
                        `${p.name}待命${CLAN_NAME[kind]}`,
                        `${CLAN_NAME[kind]} · 剩余 ${5 - count} 位。${kind === "courtier" ? "支付2钱币进入城门；晋升消耗珍珠母。" : kind === "gardener" ? "消耗粮食进入庭园。" : "消耗铁进入演武场。"}`,
                      )
                    : table.tip(
                        `${p.name} · ${CLAN_NAME[kind]}`,
                        `剩余 ${5 - count} 位，须从本行最左侧开始派遣。`,
                      ))}
                  style={at(51.5 + (i + count) * 5.0, 24.5 + row * 17.3)}
                  key={i}
                >
                  <Meeple player={player} kind={kind} size={36} />
                </button>
              ))}
            </div>
          );
        })}
        <div className="domain-original-action" style={at(80.9, 17.0, 18.4)}>
          <OriginalCard
            card={p.card}
            onInspect={onInspect}
            rowActions={
              playable && player === s.actor && task?.kind === "choice" &&
              task.room !== undefined && s.rooms[task.room].card.id === p.card.id
                ? roomRowActions(s, task.room, table.options)
                : []
            }
            reviewRows={review?.player === player ? review.rows : []}
          />
        </div>
        <div
          className="domain-lantern-display physical-lantern-cards"
          role="group"
          aria-label="灯笼区 · 底部奖励全部触发"
          style={at(45.5, 75.5, 51, 24)}
        >
          {history.starting && (
            <button
              className={`lantern-start-card is-face-down ${lanternChoice(history.starting.lantern) ? "lantern-can-resolve" : ""}`}
              data-card-face="back"
              style={{
                aspectRatio:
                  (history.retired.length || history.starting.decree ? 0.38 : 1) /
                  artAspect(startingBack(history.starting.id)),
              }}
              aria-label={`已翻面 · 起始资源卡 · ${history.starting.name}`}
              onClick={(event) => {
                const choice = lanternChoice(history.starting!.lantern);
                if (choice) table.perform(choice.action, event);
                else
                  onInspect({
                    title: `已翻面 · ${history.starting!.name}`,
                    image: art(startingBack(history.starting!.id)),
                    effects: [history.starting!.lantern],
                    description:
                      "开局领取正面的全部资源、钱币和印章。翻面后，灯笼只获得横幅上的奖励。",
                  });
              }}
              {...table.tip(
                "已翻面 · 起始资源卡 · " + history.starting.name,
                `灯笼奖励：${describe(history.starting.lantern)}${lanternChoice(history.starting.lantern) ? "；点击此牌结算。" : "；起始资源不再重复领取。"}`,
              )}
            >
              <OriginalLanternBack name={startingBack(history.starting.id)} />
            </button>
          )}
          {history.starting?.decree && (() => {
            const resource = history.starting.decree;
            const name = `decree-${resource}`;
            const effect: Effect = { kind: "gain", resource, n: 1 };
            const choice = lanternChoice(effect);
            return (
              <button
                className={`lantern-retired-card lantern-decree-card ${choice ? "lantern-can-resolve" : ""}`}
                style={{ aspectRatio: (history.retired.length ? 0.38 : 1) / artAspect(name) }}
                aria-label={`起始诏令 · 灯笼获得1${LABEL[resource]}`}
                {...table.tip("起始诏令", `每次灯笼获得1${LABEL[resource]}`, art(name))}
                onClick={(event) => choice ? table.perform(choice.action, event) : onInspect({
                  title: "起始诏令",
                  image: art(name),
                  effects: [effect],
                  description: `这张牌由起始资源卡授予，放在灯笼区。每次灯笼获得1${LABEL[resource]}。`,
                })}
              >
                <OriginalLanternBack name={name} />
              </button>
            );
          })()}
          {history.retired.map((card, index) => (
            <button
              className={`lantern-retired-card back-${card.tier} ${lanternChoice(card.lantern) ? "lantern-can-resolve" : ""}`}
              data-card-face="back"
              style={{
                aspectRatio:
                  (index < history.retired.length - 1 ? 0.38 : 1) /
                  artAspect(actionBack(card.tier)),
              }}
              aria-label={`已翻面 · ${card.name}，灯笼奖励：${describe(card.lantern)}`}
              key={`${card.id}-${index}`}
              onClick={(event) => {
                const choice = lanternChoice(card.lantern);
                if (choice) table.perform(choice.action, event);
                else
                  onInspect({
                    title: `已翻面 · ${card.name}`,
                    image: art(actionBack(card.tier)),
                    effects: [card.lantern],
                    description:
                      "这张旧行动卡已收入灯笼区，之后每次灯笼触发获得露出的奖励。",
                  });
              }}
              {...table.tip(
                `已翻面 · ${card.name}`,
                describe(card.lantern),
                art(actionBack(card.tier)),
              )}
            >
              <OriginalLanternBack name={actionBack(card.tier)} />
            </button>
          ))}
        </div>
      </div>
      {children}
    </div>
  );
}
