import type {
  Action,
  BlockedCost,
  Card,
  Die,
  Effect,
  Game,
  Starting,
  Task,
} from "../types.ts";
import {
  COLORS,
  COLOR_NAME,
  CLAN_NAME,
  DOMAIN,
  E,
  G,
  LABEL,
  START_CARD,
  STARTING,
  describe,
} from "../data.ts";
const kinds = [
  "gain",
  "resource",
  "influence",
  "lantern",
  "well",
  "gardener",
  "warrior",
  "courtier",
  "domain",
  "castle",
  "group",
  "choice",
  "pay",
  "court",
  "favor",
  "overflow",
  "actor",
  "endTurn",
  "endRound",
  "refillRoom",
];
const phases = ["draft", "turn", "resolve", "round", "over"] as const;
const currencies = ["food", "iron", "pearl", "coin", "seal", "point"] as const;
const spaces = [
  "room0",
  "room1",
  "room2",
  "room3",
  "room4",
  "well",
  "outside0",
  "outside1",
  "domain-coral",
  "domain-black",
  "domain-white",
];
const names = STARTING.map((s) => s.name);
export const CAP = 131072;
export class Reader {
  index = 0;
  values: Float64Array;
  constructor(v: Float64Array) {
    this.values = v;
  }
  n() {
    if (this.index >= this.values.length)
      throw Error("C++ 核心返回了不完整的数据");
    return this.values[this.index++];
  }
  list() {
    const n = this.n();
    if (n < 0 || n > 2048) throw Error("C++ 数据长度无效");
    return Array.from({ length: n }, () => this.n());
  }
}
export function encodeAction(a: Action): number[] {
  switch (a.type) {
    case "draft":
      return [0, a.index, 0, 0, 0];
    case "place":
      return [
        1,
        COLORS.indexOf(a.color),
        a.side === "left" ? 0 : 1,
        spaces.indexOf(a.space),
        0,
      ];
    case "choose":
      return [2, a.index, 0, 0, 0];
    case "garden":
      return [3, a.index, 0, 0, 0];
    case "warrior":
      return [4, a.yard, 0, 0, 0];
    case "gate":
      return [5, 0, 0, 0, 0];
    case "climb":
      return [
        6,
        a.courtier,
        a.steps,
        a.room === "daimyo" ? 5 : Number(a.room.slice(4)),
        0,
      ];
    case "favor":
      return [7, a.index, 0, 0, 0];
    case "resource":
      return [8, currencies.indexOf(a.resource), 0, 0, 0];
    case "domain":
      return [9, COLORS.indexOf(a.color), 0, 0, 0];
    case "castle":
      return [10, a.room, a.row, 0, 0];
    case "trade":
      return [11, currencies.indexOf(a.resource), 0, 0, 0];
    case "pay":
      return [12, 0, 0, 0, 0];
    case "stop":
      return [13, 0, 0, 0, 0];
    case "next":
      return [14, 0, 0, 0, 0];
  }
}
export function decodeAction(r: Reader): Action {
  const t = r.n(),
    a = r.n(),
    b = r.n(),
    c = r.n();
  r.n();
  switch (t) {
    case 0:
      return { type: "draft", index: a };
    case 1:
      return {
        type: "place",
        color: COLORS[a],
        side: b === 0 ? "left" : "right",
        space: spaces[c],
      };
    case 2:
      return { type: "choose", index: a };
    case 3:
      return { type: "garden", index: a };
    case 4:
      return { type: "warrior", yard: a };
    case 5:
      return { type: "gate" };
    case 6:
      return {
        type: "climb",
        courtier: a,
        steps: b,
        room: c === 5 ? "daimyo" : `room${c}`,
      };
    case 7:
      return { type: "favor", index: a };
    case 8:
      return {
        type: "resource",
        resource: currencies[a] as "food" | "iron" | "pearl",
      };
    case 9:
      return { type: "domain", color: COLORS[a] };
    case 10:
      return { type: "castle", room: a, row: b };
    case 11:
      return {
        type: "trade",
        resource: currencies[a] as "food" | "iron" | "pearl" | "coin",
      };
    case 12:
      return { type: "pay" };
    case 13:
      return { type: "stop" };
    case 14:
      return { type: "next" };
    default:
      throw Error("C++ 返回未知动作");
  }
}
export class Codec {
  effects: Task[] = [];
  cards: Card[] = [];
  starts: Starting[];
  effectMap = new Map<string, number>();
  cardMap = new Map<string, number>();
  dieIds: string[] = [];
  source: Game;
  constructor(s: Game) {
    this.source = s;
    this.starts = s.starts;
    for (let round = 1; round <= 3; round++)
      for (const c of COLORS)
        for (let i = 0; i < 3; i++) this.dieIds.push(`${round}-${c}-${i}`);
  }
  effect(e: Task): number {
    const key = JSON.stringify(e);
    const old = this.effectMap.get(key);
    if (old !== undefined) return old;
    const id = this.effects.length;
    this.effects.push(e);
    this.effectMap.set(key, id);
    if (e.kind === "group" || e.kind === "choice")
      e.effects.forEach((e) => this.effect(e));
    if (e.kind === "pay") this.effect(e.effect);
    return id;
  }
  card(c: Card) {
    const old = this.cardMap.get(c.id);
    if (old !== undefined) return old;
    const id = this.cards.length;
    this.cards.push(c);
    this.cardMap.set(c.id, id);
    c.rows.forEach((e) => this.effect(e));
    this.effect(c.lantern);
    return id;
  }
  task(e: Task): number[] {
    let a = 0,
      b = 0,
      kids: number[] = [];
    if (e.kind === "gain") {
      a = currencies.indexOf(e.resource);
      b = e.n;
    } else if (
      e.kind === "resource" ||
      e.kind === "influence" ||
      e.kind === "overflow"
    )
      a = e.n;
    else if (e.kind === "castle") {
      a = e.color ? COLORS.indexOf(e.color) : -1;
      b = Number(!!e.light);
    } else if (e.kind === "choice") {
      a = e.room === undefined ? 0 : e.room + 1;
      kids = e.effects.map((e) => this.effect(e));
    } else if (e.kind === "group")
      kids = e.effects.map((e) => this.effect(e));
    else if (e.kind === "pay") {
      a = currencies.indexOf(e.resource);
      b = e.n;
      kids = [this.effect(e.effect)];
    } else if (e.kind === "court") {
      a = Number(e.gate);
      b = Number(e.climb);
    } else if (e.kind === "actor") a = e.player;
    else if (e.kind === "refillRoom") a = e.room;
    return [kinds.indexOf(e.kind), a, b, this.effect(e), kids.length, ...kids];
  }
  die(d?: Die) {
    if (!d) return [-1, 0, 0, -1];
    let id = this.dieIds.indexOf(d.id);
    if (id < 0) {
      id = this.dieIds.length;
      this.dieIds.push(d.id);
    }
    return [d.value, COLORS.indexOf(d.color), d.position, id];
  }
  encode(): number[] {
    const s = this.source,
      v: number[] = [];
    const list = (ns: number[]) => v.push(ns.length, ...ns);
    v.push(
      s.rng,
      s.config.seed,
      s.round,
      phases.indexOf(s.phase),
      s.actor,
      s.turn,
      s.steps,
      s.clock,
    );
    list(s.order);
    list(s.draftOrder);
    list(s.starts.map((_, i) => i));
    for (const p of s.players) {
      v.push(
        ...currencies.map((r) => p[r]),
        p.influence,
        p.arrival,
        this.card(p.card),
        names.indexOf(p.start),
        p.turns,
        p.courtiers.length,
      );
      for (const c of p.courtiers)
        v.push(
          c.floor,
          c.room === "gate"
            ? -1
            : c.room === "daimyo"
              ? 5
              : Number(c.room.slice(4)),
        );
      list(p.gardeners);
      list(p.warriors);
      list(p.lanterns.map((e) => this.effect(e)));
    }
    v.push(...s.rooms.map((r) => this.card(r.card)));
    s.decks.forEach((d) => list(d.map((c) => this.card(c))));
    list(s.daimyo.taken.map((n) => n ?? -1));
    for (const color of COLORS) {
      v.push(s.bridges[color].length);
      for (const d of s.bridges[color]) v.push(...this.die(d));
    }
    for (let i = 0; i < 14; i++) {
      const key =
        i < 8 ? spaces[i] : `${i < 11 ? 0 : 1}-${spaces[i < 11 ? i : i - 3]}`;
      v.push(...this.die(s.occupied[key]));
    }
    v.push(s.pending.length);
    s.pending.forEach((t) => v.push(...this.task(t)));
    list(s.domainUsed.map((c) => COLORS.indexOf(c)));
    const startData = s.starts.map((x) => [
      this.effect(x.gain),
      this.effect(x.lantern),
      x.decree ? currencies.indexOf(x.decree) : -1,
      this.card(START_CARD(x.action)),
      names.indexOf(x.name),
    ]);
    const gardenData = s.gardens.map((g) => [
      g.cost,
      g.points,
      COLORS.indexOf(g.bridge),
      this.effect(g.effect),
    ]);
    const yardData = s.yards.map((y) => [
      y.cost,
      y.value,
      y.effects.length,
      ...y.effects.map((e) => this.effect(e)),
    ]);
    const favorIds = s.daimyo.effects.map((e) => this.effect(e)),
      wellIds = s.well.map((e) => this.effect(e));
    const domainIds = COLORS.map((c) => DOMAIN[c].map((e) => this.effect(e)));
    // Native internal effects and decree rewards must always have canonical IDs.
    [
      G("seal"),
      G("coin"),
      G("point"),
      E("courtier"),
      E("gardener"),
      E("warrior"),
    ].forEach((e) => this.effect(e));
    const global: number[] = [1, this.effects.length];
    for (const e of this.effects) global.push(...this.task(e));
    global.push(this.cards.length);
    for (const c of this.cards)
      global.push(
        c.tier,
        this.effect(c.lantern),
        c.rows.length,
        ...c.rows.map((e) => this.effect(e)),
      );
    global.push(
      startData.length,
      ...startData.flat(),
      gardenData.length,
      ...gardenData.flat(),
      yardData.length,
      ...yardData.flat(),
    );
    s.rooms.forEach((r) =>
      global.push(r.colors.length, ...r.colors.map((c) => COLORS.indexOf(c))),
    );
    global.push(favorIds.length, ...favorIds, wellIds.length, ...wellIds);
    domainIds.forEach((ids) => global.push(ids.length, ...ids));
    if (s.config.confirmRewardsAfterStep !== undefined) {
      global[0] = 2; // Extended input only; legacy saves keep their exact protocol.
      v.push(
        s.config.confirmRewardsAfterStep,
        s.players.reduce((mask, p, i) => mask | (p.human ? 1 << i : 0), 0),
      );
    }
    return [...global, ...v];
  }
  decodeTask(r: Reader): Task {
    const kind = kinds[r.n()],
      a = r.n(),
      b = r.n(),
      ref = r.n(),
      kids = r.list();
    const source = ref >= 0 ? this.effects[ref] : undefined;
    if (kind === "gain") return { kind, resource: currencies[a], n: b };
    if (kind === "resource" || kind === "influence" || kind === "overflow")
      return { kind, n: a };
    if (kind === "castle" && source) return structuredClone(source);
    if (kind === "castle")
      return {
        kind,
        ...(a >= 0 ? { color: COLORS[a] } : {}),
        ...(b ? { light: true } : { light: false }),
      };
    if (kind === "group" || kind === "choice") {
      let label =
        source && (source.kind === "group" || source.kind === "choice")
          ? source.label
          : undefined;
      if (ref === -2) label = "灯笼奖励 · 自选结算顺序";
      if (ref === -3) label = "选择一项家族行动";
      if (ref === -4) label = "入城奖励 · 选择一个浅色行动";
      if (ref === -5) label = "轮末庭园 · 选择结算顺序";
      if (ref <= -10 && ref >= -14)
        label = this.source.rooms[-10 - ref].name + " · 行动顺序";
      return {
        kind,
        effects: kids.map((id) => structuredClone(this.effects[id]) as Effect),
        ...(label ? { label } : {}),
        ...(kind === "choice" && a > 0 ? { room: a - 1 } : {}),
      };
    }
    if (kind === "pay")
      return {
        kind,
        resource: currencies[a] as "coin" | "seal",
        n: b,
        effect: this.effects[kids[0]] as Effect,
      };
    if (kind === "court") return { kind, gate: !!a, climb: !!b };
    if (kind === "actor") return { kind, player: a };
    if (kind === "refillRoom") return { kind, room: a };
    return { kind } as Task;
  }
  readDie(r: Reader): Die | undefined {
    const value = r.n(),
      color = COLORS[r.n()],
      position = r.n(),
      id = r.n();
    if (value < 0) return;
    return { id: this.dieIds[id], color, value, position };
  }
  decode(r: Reader): Game {
    const s = structuredClone(this.source);
    s.rng = r.n();
    r.n();
    s.round = r.n();
    s.phase = phases[r.n()];
    s.actor = r.n();
    s.turn = r.n();
    s.steps = r.n();
    s.clock = r.n();
    s.order = r.list();
    s.draftOrder = r.list();
    s.starts = r.list().map((i) => this.starts[i]);
    for (const p of s.players) {
      currencies.forEach((c) => (p[c] = r.n()));
      p.influence = r.n();
      p.arrival = r.n();
      p.card = structuredClone(this.cards[r.n()]);
      p.start = names[r.n()] ?? "";
      p.turns = r.n();
      p.courtiers = Array.from({ length: r.n() }, () => {
        const floor = r.n(),
          room = r.n();
        return {
          floor,
          room: room === -1 ? "gate" : room === 5 ? "daimyo" : `room${room}`,
        };
      });
      p.gardeners = r.list();
      p.warriors = r.list();
      p.lanterns = r
        .list()
        .map((id) => structuredClone(this.effects[id]) as Effect);
    }
    s.rooms.forEach((room) => (room.card = structuredClone(this.cards[r.n()])));
    s.decks = s.decks.map(() =>
      r.list().map((id) => structuredClone(this.cards[id])),
    );
    s.daimyo.taken = r.list().map((i) => (i < 0 ? null : i));
    for (const color of COLORS)
      s.bridges[color] = Array.from({ length: r.n() }, () => this.readDie(r)!);
    s.occupied = {};
    for (let i = 0; i < 14; i++) {
      const die = this.readDie(r);
      if (die) {
        const key =
          i < 8 ? spaces[i] : `${i < 11 ? 0 : 1}-${spaces[i < 11 ? i : i - 3]}`;
        s.occupied[key] = die;
      }
    }
    s.pending = Array.from({ length: r.n() }, () => this.decodeTask(r));
    s.domainUsed = r.list().map((i) => COLORS[i]);
    const n = r.n();
    for (let i = 0; i < n; i++) {
      const type = r.n(),
        player = r.n(),
        a = r.n(),
        b = r.n(),
        c = r.n(),
        d = r.n(),
        name = s.players[player].name;
      let msg = "";
      switch (type) {
        case 0: {
          const x = this.starts[a];
          msg = `${name}选择${x.name} / ${CLAN_NAME[x.action]}`;
          break;
        }
        case 1:
          msg = `${name}获得${describe(G(currencies[a], b))}`;
          break;
        case 2:
          msg = `${name}点亮灯笼`;
          break;
        case 3:
          msg = `第 ${a} 轮结束，${name}下轮先手。`;
          break;
        case 4:
          msg = "三轮结束，进行最终计分。";
          break;
        case 5:
          msg = `第 ${a} 轮开始。`;
          break;
        case 6:
          msg = `${name}兑换了 1 ${LABEL[currencies[a]]}`;
          break;
        case 7: {
          const die =
            this.source.bridges[COLORS[a]][
              b === 0 ? 0 : this.source.bridges[COLORS[a]].length - 1
            ];
          const space = spaces[c];
          const label =
            this.source.rooms.find((r) => r.id === space)?.name ??
            (space === "well"
              ? "御菊井"
              : c === 6
                ? "城外 · 园丁 / 家臣"
                : c === 7
                  ? "城外 · 家臣 / 武士"
                  : COLOR_NAME[COLORS[a]] + "领地行");
          msg = `${name}取${b === 0 ? "左" : "右"}侧${COLOR_NAME[COLORS[a]]} ${die.value} → ${label}（${d >= 0 ? "+" : ""}${d} 钱币）`;
          break;
        }
        case 8:
          msg = `${name}完成 / 跳过当前效果`;
          break;
        case 9:
          msg = `${name}领取印章（上限 5）`;
          break;
        case 10:
          msg = `${name}影响力前进至 ${a}`;
          break;
        case 11:
          msg = `${name}获得 1 ${LABEL[currencies[a]]}`;
          break;
        case 12:
          msg = `${name}派园丁进入${s.gardens[a].name}`;
          break;
        case 13:
          msg = `${name}派武士进入${a}铁演武场`;
          break;
        case 14:
          msg = `${name}派家臣到达城门`;
          break;
        case 15:
          msg = `${name}家臣晋升至${a}层`;
          break;
        case 16:
          msg = `${name}取得${this.cards[a].name}，旧卡加入灯笼区`;
          break;
        case 17:
          msg = "轮末庭园触发；仅结算本阶段开始时已有的园丁。";
          break;
      }
      if (msg) s.log.push(msg);
    }
    return s;
  }
}
export type NativeExports = {
  memory: WebAssembly.Memory;
  abi_version(): number;
  input_ptr(): number;
  output_ptr(): number;
  run(op: number, length: number, difficulty: number): number;
  set_search_budget_ms?: (milliseconds: number) => number;
  _initialize?: () => void;
};
export class NativeCore {
  exports: NativeExports;
  constructor(exports: NativeExports) {
    this.exports = exports;
    if (exports.abi_version() !== 1) throw Error("C++ 核心版本不兼容");
    exports._initialize?.();
  }
  run(game: Game, op: number, action?: Action, difficulty = 1) {
    const codec = new Codec(game),
      input = codec.encode();
    if (action) input.push(...encodeAction(action));
    if (input.length > CAP) throw Error("C++ 输入超过缓冲区");
    new Float64Array(
      this.exports.memory.buffer,
      this.exports.input_ptr(),
      input.length,
    ).set(input);
    const length = this.exports.run(op, input.length, difficulty);
    if (length < 0) throw Error(`C++ 核心拒绝操作（${length}）`);
    const result = new Float64Array(
      this.exports.memory.buffer,
      this.exports.output_ptr(),
      length,
    ).slice();
    return { codec, reader: new Reader(result) };
  }
  actions(s: Game) {
    const { reader: r } = this.run(s, 0);
    return Array.from({ length: r.n() }, () => decodeAction(r));
  }
  rewardInteraction(s: Game) {
    const { reader: r } = this.run(s, 4);
    const canSkip = !!r.n();
    const automatic = r.n() ? decodeAction(r) : null;
    // Archived cores return only the original two fields.
    const resourceRoom =
      r.index + 3 === r.values.length
        ? { food: r.n(), iron: r.n(), pearl: r.n() }
        : undefined;
    // A marked, possibly empty list means that only skipping or trading remains.
    const blockedCosts: BlockedCost[] = [];
    if (r.values[r.index] === -1) {
      r.n();
      while (r.index < r.values.length) {
        blockedCosts.push({ resource: currencies[r.n()], required: r.n(), exchangeSeals: r.n() });
      }
      return { canSkip, automatic, blockedCosts, resourceRoom };
    }
    return { canSkip, automatic, ...(resourceRoom && { resourceRoom }) };
  }
  advance(s: Game, a: Action) {
    const { codec, reader } = this.run(s, 1, a);
    return codec.decode(reader);
  }
  scores(s: Game) {
    const { reader: r } = this.run(s, 2);
    return [
      Array.from({ length: 7 }, () => r.n()),
      Array.from({ length: 7 }, () => r.n()),
    ];
  }
  choose(s: Game) {
    const difficulty = ["easy", "normal", "hard"].indexOf(s.config.difficulty),
      { reader: r } = this.run(s, 3, undefined, difficulty);
    const action = decodeAction(r),
      nodes = r.n(),
      elapsedMs = r.n();
    const tail = r.values.length - 3;
    const scoring = tail >= r.index && r.values[tail] === 0x43564e31
      ? { scoringCandidates: r.values[tail + 1], selectedScoringCandidate: r.values[tail + 2] }
      : undefined;
    if (scoring) r.values = r.values.subarray(0, tail);
    const link = r.values.length - 6;
    const linked = link >= r.index && r.values[link] === 0x4c4e4b31
      ? {
          linkedCandidates: r.values[link + 1],
          linkedWorlds: r.values[link + 2],
          linkedChanged: r.values[link + 3],
          replyBranches: r.values[link + 4],
          followBranches: r.values[link + 5],
        }
      : undefined;
    if (linked) r.values = r.values.subarray(0, link);
    const treeTail = r.values.length - 2;
    const tree = treeTail >= r.index && r.values[treeTail] === 0x54524531
      ? { treeEvaluations: r.values[treeTail + 1] }
      : undefined;
    if (tree) r.values = r.values.subarray(0, treeTail);
    const marker = r.values.length - 10;
    const hybrid = marker >= r.index && r.values[marker] === 0x48594231
      ? {
          proofs: r.values[marker + 1], alphaBetaCuts: r.values[marker + 2],
          proofHits: r.values[marker + 3], uncertainProofs: r.values[marker + 4],
          stoppedProofs: r.values[marker + 5], provenRoot: r.values[marker + 6],
          provenArms: r.values[marker + 7], reveals: r.values[marker + 8],
          proofMs: r.values[marker + 9],
        } : undefined;
    if (hybrid) r.values = r.values.subarray(0, marker);
    const details = r.values.length - 11;
    const revision = details >= r.index && r.values[details] === 0x48594232
      ? {
          revision: r.values[details + 1], widenings: r.values[details + 2],
          addedChains: r.values[details + 3], extraChains: r.values[details + 4],
          chanceSamples: r.values[details + 5], drawBranches: r.values[details + 6],
          expectations: r.values[details + 7], boundHits: r.values[details + 8],
          guidedNodes: r.values[details + 9], reorderedNodes: r.values[details + 10],
        } : undefined;
    if (revision) r.values = r.values.subarray(0, details);
    // Older frozen baselines return only the original seven fields.
    const baseDiagnostics = r.index < r.values.length ? {
      candidates: r.n(), worlds: r.n(), active: r.n(), reason: r.n(),
      candidateWorlds: r.n(), eliminated: r.n(),
    } : undefined;
    const diagnostics = baseDiagnostics ? {
      ...baseDiagnostics,
      ...scoring,
      ...linked,
      ...tree,
      ...hybrid,
      ...revision,
      ...(r.index + 3 <= r.values.length ? {
        replanning: r.n(), remainingMs: r.n(), allowanceMs: r.n(),
      } : {}),
      ...(r.index + 6 <= r.values.length ? {
        legalActions: r.n(), generatedRoots: r.n(), retainedRoots: r.n(),
        comparedRoots: r.n(), planLength: r.n(), cacheHit: r.n(),
      } : {}),
      ...(r.index + 9 <= r.values.length ? {
        algorithm: r.n(), treeNodes: r.n(), treeEdges: r.n(), simulations: r.n(),
        maxDepth: r.n(), expandedStates: r.n(), reusedVisits: r.n(),
        linkedBranches: r.n(), rolloutFailures: r.n(),
      } : {}),
      ...(r.index + 16 <= r.values.length ? {
        initialCandidates: r.n(), resumeCalls: r.n(), resumedNodes: r.n(),
        discoveredPlans: r.n(), admittedPlans: r.n(), latePlans: r.n(),
        lateAdmittedPlans: r.n(), winnerFromNew: r.n(), winnerFromLate: r.n(),
        frontierPeak: r.n(), newWinnerUpdates: r.n(), unfinishedAdmissions: r.n(),
        discoveryMs: r.n(),
        winnerSamples: r.n(), minimumActiveSamples: r.n(), maximumActiveSamples: r.n(),
      } : {}),
      ...(r.index + 5 <= r.values.length ? {
        policyCalls: r.n(), policyLeaves: r.n(), policyCandidates: r.n(),
        policyFallbacks: r.n(), policyCuts: r.n(),
      } : {}),
      ...(r.index + 2 === r.values.length ? {
        rolloutPriorityCalls: r.n(), rolloutModelValues: r.n(),
      } : {}),
    } : undefined;
    return { action, nodes, elapsedMs, diagnostics,
      backend: "C++ / WebAssembly" as const };
  }
}
export async function instantiateCore(
  bytes: BufferSource,
  // Fixed-work benchmarks inject a clock; production keeps real deadlines.
  now: () => number = () => performance.now(),
): Promise<NativeCore> {
  const imports = {
    env: {
      now,
      emscripten_notify_memory_growth: () => {},
    },
    wasi_snapshot_preview1: {
      proc_exit: (code: number) => {
        throw Error(`C++ 核心异常退出 ${code}`);
      },
      fd_write: () => 0,
      fd_close: () => 0,
      fd_seek: () => 0,
      environ_sizes_get: () => 0,
      environ_get: () => 0,
    },
  };
  const result = await WebAssembly.instantiate(bytes, imports);
  return new NativeCore(result.instance.exports as unknown as NativeExports);
}
