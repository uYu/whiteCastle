import { SEARCH_ENGINES } from "./search-engines.ts";
import type {
  Action,
  Card,
  Color,
  Config,
  Die,
  Effect,
  Game,
  Option,
  Player,
  Resource,
  Task,
} from "./types.ts";
import {
  CLAN_NAME,
  COLORS,
  COLOR_NAME,
  DAIMYO,
  DIPLOMATS,
  DOMAIN,
  E,
  G,
  GARDENS,
  I,
  LABEL,
  START_CARD,
  STARTING,
  STEWARDS,
  describe,
  domainRow,
  group,
  isDark,
} from "./data.ts";
import { dealDieTiles } from "./die-tiles.ts";
import { BLUE_YARD_FACES, YELLOW_YARD_FACES } from "./yards.ts";
export const DEFAULT_CONFIG: Config = {
  seed: 1761,
  difficulty: "normal",
  humanFirst: true,
  yardSetup: "random",
};
function random(s: { rng: number }) {
  let t = (s.rng += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  s.rng = s.rng >>> 0;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle<T>(s: { rng: number }, items: T[]): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random(s) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function note(s: Game, text: string) {
  s.log.push(text);
}
function actor(s: Game): Player {
  return s.players[s.actor];
}
function push(s: Game, ...tasks: Task[]) {
  s.pending.unshift(...structuredClone(tasks));
  s.phase = "resolve";
}
function roll(s: Game) {
  s.bridges = { coral: [], black: [], white: [] };
  for (const color of COLORS) {
    const values = [0, 0, 0]
      .map(() => 1 + Math.floor(random(s) * 6))
      .sort((a, b) => a - b);
    s.bridges[color] = values.map((value, i) => ({
      id: `${s.round}-${color}-${i}`,
      value,
      color,
      position: i,
    }));
  }
  s.occupied = {};
  s.players.forEach((p) => (p.turns = 0));
}
function blank(name: string, human: boolean): Player {
  return {
    name,
    human,
    food: 0,
    iron: 0,
    pearl: 0,
    coin: 0,
    seal: 0,
    point: 0,
    influence: 0,
    arrival: human ? 1 : 0,
    courtiers: [],
    gardeners: [],
    warriors: [],
    card: START_CARD("courtier"),
    lanterns: [],
    start: "",
    turns: 0,
  };
}
export function newGame(config: Config = DEFAULT_CONFIG): Game {
  if (
    (config.dieSetup !== undefined && config.dieSetup !== "random-v1") ||
    !Number.isSafeInteger(config.seed) ||
    !["easy", "normal", "hard"].includes(config.difficulty) ||
    (config.aiEngine !== undefined &&
      (typeof config.aiEngine !== "string" ||
        !Object.hasOwn(SEARCH_ENGINES, config.aiEngine))) ||
    typeof config.humanFirst !== "boolean" ||
    (config.confirmRewardsAfterStep !== undefined &&
      (!Number.isSafeInteger(config.confirmRewardsAfterStep) ||
        config.confirmRewardsAfterStep < 0)) ||
    (config.yardSetup !== undefined &&
      !["random", "intro"].includes(config.yardSetup))
  )
    throw Error("对局设置无效");
  const s: Game = {
    version: 1,
    config: { ...config },
    rng: config.seed >>> 0,
    round: 1,
    phase: "draft",
    players: [blank("青岚家", true), blank("赤松家", false)],
    order: config.humanFirst ? [0, 1] : [1, 0],
    actor: 0,
    turn: 0,
    rooms: [],
    decks: [[], []],
    daimyo: { id: 1, effects: [], taken: [null, null, null] },
    gardens: [],
    yards: [],
    bridges: { coral: [], black: [], white: [] },
    occupied: {},
    well: [G("pearl"), G("iron")],
    starts: [],
    draftOrder: [],
    pending: [],
    domainUsed: [],
    log: [],
    steps: 0,
    clock: 2,
  };
  s.players[s.order[0]].arrival = 1;
  s.players[s.order[1]].arrival = 0;
  let ss: Card[], ds: Card[];
  do {
    ss = shuffle(
      s,
      STEWARDS.filter((c) => !c.removed),
    );
    ds = shuffle(
      s,
      DIPLOMATS.filter((c) => !c.removed),
    );
  } while (
    new Set(
      [...ss.slice(0, 3), ...ds.slice(0, 2)].flatMap((c) =>
        c.rows
          .filter(isDark)
          .map((e) => (e.kind === "pay" ? e.effect.kind : e.kind)),
      ),
    ).size === 1
  );
  // Prepare room cards before dealing the physical die tiles.
  s.rooms = [0, 1, 2, 3, 4].map((i) => ({
    id: `room${i}`,
    floor: i < 3 ? 1 : 2,
    name:
      i < 3 ? ["松之间", "竹之间", "梅之间"][i] : ["鹤之间", "月之间"][i - 3],
    card: i < 3 ? ss.shift()! : ds.shift()!,
    colors: [],
  }));
  if (config.dieSetup === "random-v1") {
    const tiles = dealDieTiles((items) => shuffle(s, items));
    s.rooms.forEach((room, i) => {
      room.colors = tiles.rooms[i].map((tile) => tile.color);
    });
    s.well = structuredClone(tiles.well.map((tile) => tile.reward));
  } else {
    // Old archives retain the introductory Well and original RNG sequence.
    do {
      const tiles = shuffle(s, [
        ...Array<Color>(4).fill("coral"),
        ...Array<Color>(4).fill("black"),
        ...Array<Color>(5).fill("white"),
      ]);
      const first = shuffle(s, COLORS);
      for (const color of first) tiles.splice(tiles.indexOf(color), 1);
      s.rooms.forEach((room, i) => {
        room.colors =
          i < 3
            ? [first[i], tiles.pop()!, tiles.pop()!]
            : [tiles.pop()!, tiles.pop()!];
      });
    } while (s.rooms.some((room) => new Set(room.colors).size < 2));
  }
  s.decks = [ss, ds];
  const daimyo = Math.floor(random(s) * DAIMYO.length);
  s.daimyo = {
    id: daimyo + 1,
    effects: structuredClone(DAIMYO[daimyo]),
    taken: [null, null, null],
  };
  const stones = shuffle(
    s,
    GARDENS.filter((g) => g.type === "stone"),
  );
  const plants = shuffle(
    s,
    GARDENS.filter((g) => g.type === "plant"),
  );
  s.gardens = COLORS.flatMap((bridge) => [
    { ...stones.pop()!, bridge },
    { ...plants.pop()!, bridge },
  ]);
  // Untagged saves keep their original first-game layout and RNG sequence.
  // New games draw two distinct visible blue faces and two distinct yellow faces.
  if (config.yardSetup === "random") {
    const blue = shuffle(s, BLUE_YARD_FACES).slice(0, 2);
    const yellow = shuffle(s, YELLOW_YARD_FACES).slice(0, 2);
    s.yards = [
      { cost: 1, value: 1, effects: [structuredClone(yellow[1].effect)] },
      { cost: 3, value: 1, effects: [structuredClone(blue[1].effect)] },
      {
        cost: 5,
        value: 2,
        effects: structuredClone([blue[0].effect, yellow[0].effect]),
      },
    ];
  } else
    s.yards = [
      { cost: 1, value: 1, effects: [G("point", 2)] },
      { cost: 3, value: 1, effects: [{ kind: "castle", color: "white" }] },
      {
        cost: 5,
        value: 2,
        effects: [{ kind: "castle", color: "black" }, I(2)],
      },
    ];
  const starts = shuffle(s, STARTING).slice(0, 3);
  const actions = shuffle(s, [
    "courtier",
    "courtier",
    "gardener",
    "gardener",
    "warrior",
    "warrior",
  ] as const);
  s.starts = starts.map((x, i) => ({ ...x, action: actions[i] }));
  s.draftOrder = s.order.slice().reverse();
  s.actor = s.draftOrder[0];
  roll(s);
  note(s, "姬路城开局。依逆序选择起始卡组。");
  return s;
}
export function visibleDomain(s: Game, player: number, color: Color): Effect[] {
  const p = s.players[player];
  const n =
    color === "coral"
      ? p.courtiers.length
      : color === "black"
        ? p.gardeners.length
        : p.warriors.length;
  return DOMAIN[color].slice(0, n + 1);
}
export function spaceValue(space: string): number {
  return space === "well"
    ? 1
    : space.startsWith("domain")
      ? 6
      : space === "outside0" || space === "outside1"
        ? 5
        : Number(space.slice(4)) < 3
          ? 3
          : 4;
}
function occupiedKey(s: Game, space: string) {
  return space.startsWith("domain") ? `${s.actor}-${space}` : space;
}
export function getDie(
  s: Game,
  color: Color,
  side: "left" | "right",
): Die | undefined {
  const ds = s.bridges[color];
  if (!ds.length) return;
  const d = side === "left" ? ds[0] : ds.at(-1)!;
  if (ds.length === 1 && (d.position === 0) !== (side === "left")) return;
  return d;
}
export function placementReason(
  s: Game,
  color: Color,
  side: "left" | "right",
  space: string,
): string | null {
  const d = getDie(s, color, side);
  if (!d) return "只能拿桥两端的骰子";
  if (space !== "well" && s.occupied[occupiedKey(s, space)])
    return "双人局不可叠骰";
  if (space.startsWith("domain-") && space.slice(7) !== color)
    return "骰色须与领地行一致";
  const room = s.rooms.find((r) => r.id === space);
  if (room && !room.colors.includes(color)) return "此房间没有该颜色骰标";
  const known =
    space === "well" ||
    [
      "outside0",
      "outside1",
      ...COLORS.map((c) => "domain-" + c),
      ...s.rooms.map((r) => r.id),
    ].includes(space);
  if (!known) return "位置无效";
  if (actor(s).coin < spaceValue(space) - d.value)
    return "钱币不足，灯笼收入不能预支";
  return null;
}
function castleChoices(
  s: Game,
  e: Extract<Effect, { kind: "castle" }>,
): Option[] {
  return s.rooms.flatMap((room, i) =>
    room.card.rows.flatMap((row, j) => {
      if ((e.light && isDark(row)) || (e.color && room.colors[j] !== e.color))
        return [];
      return [
        {
          action: { type: "castle", room: i, row: j } as Action,
          label: `${room.name} · ${describe(row)}`,
        },
      ];
    }),
  );
}
export function legalOptions(s: Game, withTrades = true): Option[] {
  const p = actor(s),
    out: Option[] = [];
  if (s.phase === "over") return [];
  if (s.phase === "draft")
    return s.starts.map((x, index) => ({
      action: { type: "draft", index },
      label: x.name + " · " + CLAN_NAME[x.action],
      detail:
        describe(x.gain) +
        "；灯笼：" +
        describe(x.lantern) +
        (x.decree ? "；诏令：每次灯笼 +1 " + LABEL[x.decree] : ""),
    }));
  if (s.phase === "round")
    return [{ action: { type: "next" }, label: "结算庭园，进入下一轮" }];
  if (s.phase === "turn") {
    for (const color of COLORS)
      for (const side of ["left", "right"] as const) {
        const die = getDie(s, color, side);
        if (!die) continue;
        for (const space of [
          "well",
          "outside0",
          "outside1",
          ...s.rooms.map((r) => r.id),
          `domain-${color}`,
        ])
          if (!placementReason(s, color, side, space))
            out.push({
              action: { type: "place", color, side, space },
              label: `${COLOR_NAME[color]} ${die.value} → ${spaceName(s, space)}`,
              detail: `${die.value - spaceValue(space) >= 0 ? "+" : ""}${die.value - spaceValue(space)} 钱币${side === "left" ? " · 灯笼奖励" : ""}`,
            });
      }
  } else {
    const t = s.pending[0];
    if (!t) return [];
    switch (t.kind) {
      case "group":
      case "choice":
        t.effects.forEach((e, index) =>
          out.push({ action: { type: "choose", index }, label: describe(e) }),
        );
        break;
      case "pay":
        if (p[t.resource] >= t.n)
          out.push({
            action: { type: "pay" },
            label: `支付 ${t.n} ${LABEL[t.resource]}`,
            detail: describe(t.effect),
          });
        break;
      case "resource":
        for (const resource of ["food", "iron", "pearl"] as Resource[])
          out.push({
            action: { type: "resource", resource },
            label: `获得 1 ${LABEL[resource]}`,
            detail: `现有 ${p[resource]} / 7`,
          });
        break;
      case "gardener":
        if (p.gardeners.length < 5)
          s.gardens.forEach((g, index) => {
            if (!p.gardeners.includes(index) && p.food >= g.cost)
              out.push({
                action: { type: "garden", index },
                label: `${g.name} · ${g.cost} 粮食`,
                detail: `${g.points} 终局分 · ${describe(g.effect)}`,
              });
          });
        break;
      case "warrior":
        if (p.warriors.length < 5)
          s.yards.forEach((y, yard) => {
            if (p.iron >= y.cost)
              out.push({
                action: { type: "warrior", yard },
                label: `${y.cost} 铁演武场`,
                detail: `倍率 ${y.value} · ${y.effects.map(describe).join(" ＋ ")}`,
              });
          });
        break;
      case "court":
        if (t.gate && p.coin >= 2 && p.courtiers.length < 5)
          out.push({
            action: { type: "gate" },
            label: "谒见 · 派家臣到城门",
            detail: "支付 2 钱币",
          });
        if (t.climb)
          p.courtiers.forEach((c, courtier) => {
            for (const steps of [1, 2]) {
              const floor = c.floor + steps;
              if (floor > 3 || p.pearl < (steps === 1 ? 2 : 5)) continue;
              const rooms =
                floor === 3
                  ? [{ id: "daimyo", name: "大名居室" }]
                  : s.rooms.filter((r) => r.floor === floor);
              for (const room of rooms)
                out.push({
                  action: { type: "climb", courtier, steps, room: room.id },
                  label: `家臣 ${courtier + 1} → ${room.name}`,
                  detail: `晋升 ${steps} 层 · ${steps === 1 ? 2 : 5} 珍珠母`,
                });
            }
          });
        break;
      case "favor":
        s.daimyo.effects.forEach((e, index) => {
          if (s.daimyo.taken[index] === null)
            out.push({ action: { type: "favor", index }, label: describe(e) });
        });
        break;
      case "domain":
        for (const color of COLORS)
          if (!s.domainUsed.includes(color))
            out.push({
              action: { type: "domain", color },
              label: `${COLOR_NAME[color]}领地行`,
              detail:
                visibleDomain(s, s.actor, color).map(describe).join(" ＋ ") +
                " → " +
                describe(domainRow(p.card, color)),
            });
        break;
      case "castle":
        out.push(...castleChoices(s, t));
        break;
      case "influence": {
        const next = p.influence + 1,
          cost = next === 6 ? 1 : next === 11 ? 2 : next === 15 ? 3 : 0;
        if (p.influence < 20 && p.seal >= cost)
          out.push({
            action: { type: "pay" },
            label: cost ? `支付 ${cost} 印章，跨过季节关卡` : `影响力前进 1 格`,
            detail: `剩余 ${t.n} 步`,
          });
        break;
      }
      case "overflow":
        out.push({
          action: { type: "pay" },
          label: "领取印章",
          detail: "超出上限的印章会舍弃；可先兑换再领取",
        });
        break;
    }
    const startingRewards =
      s.round === 1 &&
      s.turn === 0 &&
      Object.keys(s.occupied).length === 0 &&
      s.players.some((p) => p.start !== "");
    if (!startingRewards)
      out.push({
        action: { type: "stop" },
        label:
          t.kind === "court"
            ? "完成家臣行动"
            : t.kind === "group"
              ? "跳过剩余效果"
              : "跳过此效果",
      });
  }
  if (withTrades && p.seal > 0) {
    out.push({
      action: { type: "trade", resource: "coin" },
      label: "1 印章 → 1 钱币",
    });
    if (p.seal >= 2)
      for (const resource of ["food", "iron", "pearl"] as Resource[])
        if (p[resource] < 7)
          out.push({
            action: { type: "trade", resource },
            label: `2 印章 → 1 ${LABEL[resource]}`,
          });
  }
  return out;
}
export const legalActions = (s: Game): Action[] =>
  legalOptions(s).map((x) => x.action);
export function spaceName(s: Game, id: string) {
  return (
    s.rooms.find((r) => r.id === id)?.name ??
    (id === "well"
      ? "御菊井"
      : id === "outside0"
        ? "城外 · 园丁 / 家臣"
        : id === "outside1"
          ? "城外 · 家臣 / 武士"
          : id.startsWith("domain-")
            ? COLOR_NAME[id.slice(7) as Color] + "领地行"
            : id)
  );
}
function normalize(s: Game) {
  let guard = 0;
  while (s.phase === "resolve" && s.pending.length) {
    if (++guard > 300) throw Error("行动链过长");
    const t = s.pending[0],
      p = actor(s);
    switch (t.kind) {
      case "gain": {
        s.pending.shift();
        if (t.resource === "seal" && p.seal + t.n > 5) {
          push(s, { kind: "overflow", n: t.n });
          break;
        }
        p[t.resource] = Math.min(
          t.resource === "seal"
            ? 5
            : ["food", "iron", "pearl"].includes(t.resource)
              ? 7
              : Infinity,
          p[t.resource] + t.n,
        );
        note(s, `${p.name}获得${describe(t)}`);
        break;
      }
      case "group":
      case "choice":
        if (t.effects.length === 0) {
          s.pending.shift();
          break;
        }
        if (
          t.effects.length === 1 &&
          !(
            p.human &&
            s.config.confirmRewardsAfterStep !== undefined &&
            s.steps > s.config.confirmRewardsAfterStep
          )
        ) {
          s.pending.shift();
          push(s, t.effects[0]);
          break;
        }
        return;
      case "courtier":
        s.pending[0] = { kind: "court", gate: true, climb: true };
        break;
      case "lantern":
        s.pending.shift();
        note(s, `${p.name}点亮灯笼`);
        push(s, {
          kind: "group",
          effects: structuredClone(p.lanterns),
          label: "灯笼奖励 · 自选结算顺序",
        });
        break;
      case "well":
        s.pending.shift();
        push(s, group(G("seal"), ...s.well));
        break;
      case "actor":
        s.pending.shift();
        s.actor = t.player;
        s.domainUsed = [];
        break;
      case "endTurn": {
        s.pending.shift();
        p.turns++;
        s.turn++;
        s.domainUsed = [];
        if (s.turn === 6) {
          s.order.sort(
            (a, b) =>
              s.players[b].influence - s.players[a].influence ||
              s.players[b].arrival - s.players[a].arrival,
          );
          s.actor = s.order[0];
          if (s.round === 3) {
            s.phase = "over";
            note(s, "三轮结束，进行最终计分。");
          } else {
            s.phase = "round";
            note(
              s,
              `第 ${s.round} 轮结束，${s.players[s.actor].name}下轮先手。`,
            );
          }
        } else {
          s.actor = s.order[s.turn % 2];
          s.phase = "turn";
        }
        break;
      }
      case "endRound":
        s.pending.shift();
        s.round++;
        s.turn = 0;
        s.actor = s.order[0];
        roll(s);
        s.domainUsed = [];
        s.phase = "turn";
        note(s, `第 ${s.round} 轮开始。`);
        break;
      case "favor":
        if (s.daimyo.taken.every((x) => x !== null)) {
          s.pending.shift();
          break;
        }
        return;
      case "influence":
        if (t.n <= 0 || p.influence >= 20) {
          s.pending.shift();
          break;
        }
        return;
      case "court":
        if (!t.gate && !t.climb) {
          s.pending.shift();
          break;
        }
        return;
      default:
        return;
    }
  }
  // Initial-resource choices finish before the next player drafts.
  if (s.phase === "resolve" && !s.pending.length) {
    if (s.draftOrder.length) {
      s.actor = s.draftOrder[0];
      s.phase = "draft";
    } else {
      s.phase = "turn";
      s.actor = s.order[0];
    }
  }
}
export function advance(state: Game, action: Action): Game {
  const found = legalActions(state).some(
    (a) => JSON.stringify(a) === JSON.stringify(action),
  );
  if (!found) throw Error("不合法的行动：" + JSON.stringify(action));
  const s = structuredClone(state),
    p = actor(s);
  s.steps++;
  const t = s.pending[0];
  if (action.type === "trade") {
    const cost = action.resource === "coin" ? 1 : 2;
    p.seal -= cost;
    p[action.resource]++;
    note(s, `${p.name}兑换了 1 ${LABEL[action.resource]}`);
    return s;
  }
  switch (action.type) {
    case "draft": {
      const start = s.starts.splice(action.index, 1)[0];
      p.card = START_CARD(start.action);
      p.start = start.name;
      p.lanterns = [start.lantern];
      if (start.decree) p.lanterns.push(G(start.decree));
      s.draftOrder.shift();
      note(s, `${p.name}选择${start.name} / ${CLAN_NAME[start.action]}`);
      push(s, start.gain);
      break;
    }
    case "place": {
      const die = getDie(s, action.color, action.side)!;
      s.bridges[action.color] = s.bridges[action.color].filter(
        (d) => d.id !== die.id,
      ); // Track which end a lone die still occupies.
      if (s.bridges[action.color].length === 2) {
        const ds = s.bridges[action.color];
        if (action.side === "left") ds[0].position = 0;
        else ds[ds.length - 1].position = 2;
      }
      s.occupied[occupiedKey(s, action.space)] = die;
      const difference = die.value - spaceValue(action.space);
      p.coin += difference;
      note(
        s,
        `${p.name}取${action.side === "left" ? "左" : "右"}侧${COLOR_NAME[die.color]} ${die.value} → ${spaceName(s, action.space)}（${difference >= 0 ? "+" : ""}${difference} 钱币）`,
      );
      let effect: Effect;
      const room = s.rooms.find((r) => r.id === action.space);
      if (room)
        effect = {
          kind: "group",
          effects: room.card.rows.filter(
            (_, i) => room.colors[i] === die.color,
          ),
          label: room.name + " · 行动顺序",
        };
      else if (action.space === "well") effect = E("well");
      else if (action.space.startsWith("domain-")) {
        const color = action.color;
        push(
          s,
          ...(action.side === "left" ? [E("lantern")] : []),
          group(...visibleDomain(s, s.actor, color)),
          domainRow(p.card, color),
          { kind: "endTurn" },
        );
        break;
      } else
        effect = {
          kind: "choice",
          effects:
            action.space === "outside0"
              ? [E("gardener"), E("courtier")]
              : [E("courtier"), E("warrior")],
          label: "选择一项家族行动",
        };
      push(s, ...(action.side === "left" ? [E("lantern")] : []), effect, {
        kind: "endTurn",
      });
      break;
    }
    case "choose":
      if (t.kind === "group" || t.kind === "choice") {
        const chosen = t.effects[action.index];
        if (t.kind === "choice") s.pending.shift();
        else t.effects.splice(action.index, 1);
        push(s, chosen);
      }
      break;
    case "stop":
      s.pending.shift();
      note(s, `${p.name}完成 / 跳过当前效果`);
      break;
    case "pay":
      if (t.kind === "pay") {
        p[t.resource] -= t.n;
        s.pending.shift();
        push(s, t.effect);
      } else if (t.kind === "overflow") {
        p.seal = Math.min(5, p.seal + t.n);
        s.pending.shift();
        note(s, `${p.name}领取印章（上限 5）`);
      } else if (t.kind === "influence") {
        const next = p.influence + 1;
        p.seal -= next === 6 ? 1 : next === 11 ? 2 : next === 15 ? 3 : 0;
        p.influence = next;
        p.arrival = ++s.clock;
        t.n--;
        note(s, `${p.name}影响力前进至 ${next}`);
      }
      break;
    case "resource":
      if (t.kind === "resource") {
        p[action.resource] = Math.min(7, p[action.resource] + 1);
        t.n--;
        note(s, `${p.name}获得 1 ${LABEL[action.resource]}`);
        if (t.n === 0) s.pending.shift();
      }
      break;
    case "garden": {
      const garden = s.gardens[action.index];
      p.food -= garden.cost;
      p.gardeners.push(action.index);
      s.pending.shift();
      note(s, `${p.name}派园丁进入${garden.name}`);
      push(s, garden.effect);
      break;
    }
    case "warrior": {
      const yard = s.yards[action.yard];
      p.iron -= yard.cost;
      p.warriors.push(action.yard);
      s.pending.shift();
      note(s, `${p.name}派武士进入${yard.cost}铁演武场`);
      push(s, group(...yard.effects));
      break;
    }
    case "gate":
      if (t.kind === "court") {
        p.coin -= 2;
        p.courtiers.push({ floor: 0, room: "gate" });
        t.gate = false;
        note(s, `${p.name}派家臣到达城门`);
      }
      break;
    case "climb":
      if (t.kind === "court") {
        t.climb = false;
        p.pearl -= action.steps === 1 ? 2 : 5;
        const c = p.courtiers[action.courtier];
        c.floor += action.steps;
        c.room = action.room;
        note(s, `${p.name}家臣晋升至${c.floor}层`);
        if (c.floor === 3) {
          push(s, E("lantern"), { kind: "favor" });
        } else {
          const room = s.rooms.find((r) => r.id === c.room)!;
          const card = structuredClone(room.card);
          const light = card.rows.filter((e) => !isDark(e));
          if (s.decks[c.floor - 1].length) {
            p.lanterns.push(p.card.lantern);
            p.card = card;
            room.card = s.decks[c.floor - 1].shift()!;
            note(s, `${p.name}取得${card.name}，旧卡加入灯笼区`);
          }
          push(s, {
            kind: "choice",
            effects: light,
            label: "入城奖励 · 选择一个浅色行动",
          });
        }
      }
      break;
    case "favor":
      s.pending.shift();
      s.daimyo.taken[action.index] = s.actor;
      push(s, s.daimyo.effects[action.index]);
      break;
    case "domain":
      s.pending.shift();
      s.domainUsed.push(action.color);
      push(
        s,
        group(...visibleDomain(s, s.actor, action.color)),
        domainRow(p.card, action.color),
      );
      break;
    case "castle":
      s.pending.shift();
      push(s, s.rooms[action.room].card.rows[action.row]);
      break;
    case "next": {
      const snapshot = s.order.map((player) => ({
        player,
        effects: s.players[player].gardeners
          .filter((i) => s.bridges[s.gardens[i].bridge].length > 0)
          .map((i) => structuredClone(s.gardens[i].effect)),
      }));
      s.pending = [];
      for (const entry of snapshot)
        s.pending.push(
          { kind: "actor", player: entry.player },
          {
            kind: "group",
            effects: entry.effects,
            label: "轮末庭园 · 选择结算顺序",
          },
        );
      s.pending.push({ kind: "endRound" });
      s.phase = "resolve";
      note(s, "轮末庭园触发；仅结算本阶段开始时已有的园丁。");
      break;
    }
  }
  normalize(s);
  return s;
}
export function score(s: Game, index: number): Record<string, number> {
  const p = s.players[index];
  const inside = p.courtiers.filter((c) => c.floor > 0).length;
  const time =
    p.influence >= 15
      ? p.influence - 5
      : p.influence >= 11
        ? 6
        : p.influence >= 6
          ? 3
          : 0;
  return {
    家族分: p.point,
    钱币与印章: Math.floor((p.coin + p.seal) / 5),
    剩余资源: (["food", "iron", "pearl"] as Resource[]).reduce(
      (n, r) => n + (p[r] === 7 ? 2 : p[r] >= 3 ? 1 : 0),
      0,
    ),
    岁时影响力: time,
    家臣: p.courtiers.reduce((n, c) => n + [1, 3, 6, 10][c.floor], 0),
    武士: p.warriors.reduce((n, y) => n + s.yards[y].value, 0) * inside,
    园丁: p.gardeners.reduce((n, i) => n + s.gardens[i].points, 0),
  };
}
export function total(s: Game, index: number) {
  return Object.values(score(s, index)).reduce((a, b) => a + b, 0);
}
export function ranking(s: Game) {
  return [0, 1].sort(
    (a, b) =>
      total(s, b) - total(s, a) || s.order.indexOf(a) - s.order.indexOf(b),
  );
}
export function prompt(s: Game): string {
  if (s.phase === "draft") return "选择一组起始卡";
  if (s.phase === "turn") return "从桥的一端选取骰子";
  if (s.phase === "round") return "本轮结束 · 庭园即将结算";
  if (s.phase === "over") return "三轮已毕 · 家名留城";
  const t = s.pending[0];
  if (!t) return "";
  switch (t.kind) {
    case "group":
      return t.label ?? "依次结算 · 选择下一项效果";
    case "choice":
      return t.label ?? "选择一项效果";
    case "court":
      return "家臣行动 · 谒见与晋升各至多一次";
    case "resource":
      return `选择资源 · 还可获得 ${t.n} 个`;
    case "gardener":
      return "园丁行动 · 选择一座庭园";
    case "warrior":
      return "武士行动 · 选择演武场";
    case "favor":
      return "大名的恩惠 · 选择空位";
    case "pay":
      return "可选付费行动";
    case "domain":
      return "激活一行个人领地";
    case "castle":
      return "选择一个城内行动";
    case "influence":
      return "岁时轨道 · 前进或停下";
    case "overflow":
      return "印章超过上限 · 可先兑换";
    default:
      return "结算行动";
  }
}
