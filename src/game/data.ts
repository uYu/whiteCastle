import type {
  Card,
  Clan,
  Color,
  Currency,
  Effect,
  Garden,
  Starting,
} from "./types.ts";
export const COLORS: Color[] = ["coral", "black", "white"];
export const COLOR_NAME: Record<Color, string> = {
  coral: "珊瑚",
  black: "墨黑",
  white: "象牙",
};
export const CLAN_NAME: Record<Clan, string> = {
  courtier: "家臣",
  gardener: "园丁",
  warrior: "武士",
};
export const LABEL: Record<string, string> = {
  food: "粮食",
  iron: "铁",
  pearl: "珍珠母",
  coin: "钱币",
  seal: "大名印章",
  point: "家族分",
  influence: "影响力",
  lantern: "灯笼",
  well: "御菊井",
  courtier: "家臣",
  gardener: "园丁",
  warrior: "武士",
  domain: "个人领地",
  castle: "城内行动",
};
export const G = (resource: Currency, n = 1): Effect => ({
  kind: "gain",
  resource,
  n,
});
export const E = (
  kind: "lantern" | "well" | "courtier" | "gardener" | "warrior" | "domain",
): Effect => ({ kind });
export const I = (n = 1): Effect => ({ kind: "influence", n });
export const R = (n = 1): Effect => ({ kind: "resource", n });
export const group = (...effects: Effect[]): Effect => ({
  kind: "group",
  effects,
});
const pay = (resource: "coin" | "seal", n: number, effect: Effect): Effect => ({
  kind: "pay",
  resource,
  n,
  effect,
});
const main = (kind: Clan): Effect => pay("seal", 1, E(kind));
const castle = (light = false, color?: Color): Effect => ({
  kind: "castle",
  light,
  color,
});
const choice = (...effects: Effect[]): Effect => ({ kind: "choice", effects });
function card(tier: 1 | 2, id: number, rows: Effect[], removed = false): Card {
  return {
    id: `${tier === 1 ? "s" : "d"}${id}`,
    name: `${tier === 1 ? "执事" : "外交官"} ${String(id).padStart(2, "0")}`,
    tier,
    rows,
    removed,
    lantern: G(tier === 1 ? "coin" : "point"),
  };
}
export const STEWARDS: Card[] = [
  card(
    1,
    1,
    [
      main("courtier"),
      group(G("seal"), G("point")),
      group(G("food"), E("lantern")),
    ],
    true,
  ),
  card(1, 2, [I(), main("gardener"), G("food", 2)]),
  card(1, 3, [I(), G("pearl", 2), main("warrior")]),
  card(1, 4, [main("warrior"), group(G("coin"), E("well")), E("lantern")]),
  card(1, 5, [main("courtier"), I(), G("iron", 2)]),
  card(1, 6, [group(G("coin"), E("well")), main("courtier"), G("food", 2)]),
  card(1, 7, [R(2), group(G("pearl"), E("lantern")), main("warrior")], true),
  card(1, 8, [
    group(G("seal"), R()),
    main("courtier"),
    group(G("iron"), G("food")),
  ]),
  card(1, 9, [main("courtier"), E("lantern"), G("point", 2)], true),
  card(1, 10, [G("iron", 2), E("lantern"), main("gardener")]),
  card(1, 11, [group(G("iron"), E("lantern")), main("gardener"), R(2)], true),
  card(1, 12, [group(G("coin"), E("well")), main("gardener"), I()], true),
  card(1, 13, [G("point", 2), group(G("seal"), R()), main("warrior")], true),
  card(1, 14, [G("pearl", 2), group(G("seal"), G("point")), main("gardener")]),
  card(1, 15, [
    main("warrior"),
    group(G("food"), G("pearl")),
    group(G("iron"), E("lantern")),
  ]),
];
export const DIPLOMATS: Card[] = [
  card(2, 1, [group(G("point", 2), E("well")), E("gardener")]),
  card(2, 2, [E("courtier"), group(G("point", 2), E("well"))]),
  card(2, 3, [group(G("coin", 2), E("lantern")), E("warrior")]),
  card(2, 4, [group(I(), E("lantern")), E("gardener")]),
  card(2, 5, [E("courtier"), I(2)]),
  card(2, 6, [R(3), E("gardener")], true),
  card(2, 7, [I(2), E("gardener")]),
  card(2, 8, [E("courtier"), R(3)], true),
  card(2, 9, [E("warrior"), R(3)]),
  card(2, 10, [group(G("point", 2), E("well")), E("warrior")], true),
  card(2, 11, [E("warrior"), I(2)]),
  card(2, 12, [E("courtier"), group(G("point"), E("lantern"))]),
];
export const DAIMYO: Effect[][] = [
  [castle(true), G("iron", 2), G("coin", 3)],
  [E("well"), G("point", 2), G("seal", 2)],
  [E("well"), G("food", 2), I(2)],
  [castle(true), G("pearl", 2), G("point", 2)],
  [E("lantern"), G("iron", 2), G("seal", 2)],
  [E("lantern"), I(2), G("coin", 3)],
  [castle(false, "coral"), castle(false, "black"), castle(false, "white")],
  [castle(true), I(2), G("seal", 2)],
  [E("lantern"), G("food", 2), G("point", 2)],
  [E("well"), G("pearl", 2), G("coin", 3)],
];
export const GARDENS: Omit<Garden, "bridge">[] = [
  {
    id: "stone1",
    name: "印章之庭",
    type: "stone",
    cost: 2,
    points: 3,
    effect: G("seal", 2),
  },
  {
    id: "stone2",
    name: "砂纹之庭",
    type: "stone",
    cost: 1,
    points: 1,
    effect: G("coin", 3),
  },
  {
    id: "stone3",
    name: "清泉之庭",
    type: "stone",
    cost: 1,
    points: 1,
    effect: R(2),
  },
  {
    id: "stone4",
    name: "灯影之庭",
    type: "stone",
    cost: 2,
    points: 3,
    effect: E("lantern"),
  },
  {
    id: "stone5",
    name: "古井之庭",
    type: "stone",
    cost: 3,
    points: 5,
    effect: E("well"),
  },
  {
    id: "stone6",
    name: "松石之庭",
    type: "stone",
    cost: 2,
    points: 3,
    effect: castle(true),
  },
  {
    id: "plant1",
    name: "青枫之庭",
    type: "plant",
    cost: 5,
    points: 9,
    effect: pay("coin", 4, castle()),
  },
  {
    id: "plant2",
    name: "苔绿之庭",
    type: "plant",
    cost: 4,
    points: 7,
    effect: pay("coin", 3, E("gardener")),
  },
  {
    id: "plant3",
    name: "花见之庭",
    type: "plant",
    cost: 3,
    points: 5,
    effect: pay("coin", 4, choice(E("courtier"), E("warrior"), E("gardener"))),
  },
  {
    id: "plant4",
    name: "竹影之庭",
    type: "plant",
    cost: 3,
    points: 5,
    effect: pay("coin", 4, E("domain")),
  },
  {
    id: "plant5",
    name: "菖蒲之庭",
    type: "plant",
    cost: 4,
    points: 7,
    effect: pay("coin", 3, E("warrior")),
  },
  {
    id: "plant6",
    name: "山樱之庭",
    type: "plant",
    cost: 4,
    points: 7,
    effect: pay("coin", 3, E("courtier")),
  },
];
export const STARTING: Omit<Starting, "action">[] = [
  {
    id: "pearl1",
    name: "稻穗与铁",
    gain: group(G("food", 2), G("iron"), G("coin", 2), G("seal")),
    lantern: G("pearl"),
    decree: "coin",
  },
  {
    id: "pearl2",
    name: "自由之礼",
    gain: group(R(2), G("coin", 4), G("seal", 2)),
    lantern: G("pearl"),
  },
  {
    id: "pearl3",
    name: "匠人之礼",
    gain: group(G("iron", 2), G("pearl"), G("coin", 5), G("seal")),
    lantern: G("pearl"),
  },
  {
    id: "iron1",
    name: "丰饶之礼",
    gain: group(G("food"), G("iron", 2), G("pearl"), G("coin", 3), G("seal")),
    lantern: G("iron"),
  },
  {
    id: "iron2",
    name: "贝光之礼",
    gain: group(G("pearl", 2), G("iron"), G("coin", 4)),
    lantern: G("iron"),
    decree: "seal",
  },
  {
    id: "iron3",
    name: "三色之礼",
    gain: group(R(3), G("coin", 4), G("seal")),
    lantern: G("iron"),
  },
  {
    id: "food1",
    name: "大名之礼",
    gain: group(R(), G("coin", 2), G("seal", 2)),
    lantern: G("food"),
    decree: "point",
  },
  {
    id: "food2",
    name: "百工之礼",
    gain: group(
      G("food", 2),
      G("iron", 2),
      G("pearl"),
      G("coin", 4),
      G("seal"),
    ),
    lantern: G("food"),
  },
  {
    id: "food3",
    name: "秋收之礼",
    gain: group(G("food", 4), G("iron", 2), G("coin", 3), G("seal", 2)),
    lantern: G("food"),
  },
];
export const START_CARD = (kind: Clan): Card => ({
  id: `start-${kind}`,
  name: `起始 · ${CLAN_NAME[kind]}`,
  tier: 0,
  rows: [E(kind), E(kind), E(kind)],
  lantern: I(),
});
export const DOMAIN: Record<Color, Effect[]> = {
  coral: [G("food"), G("food"), G("food"), G("coin", 2), G("food"), G("seal")],
  black: [
    G("iron"),
    G("iron"),
    G("iron"),
    E("lantern"),
    G("iron"),
    G("coin", 2),
  ],
  white: [
    G("pearl"),
    G("pearl"),
    G("pearl"),
    G("seal"),
    G("pearl"),
    E("lantern"),
  ],
};
export function isDark(e: Effect): boolean {
  return (
    ["courtier", "gardener", "warrior"].includes(e.kind) ||
    (e.kind === "pay" && e.resource === "seal")
  );
}
export function domainRow(card: Card, color: Color): Effect {
  const row = COLORS.indexOf(color);
  return card.rows[card.tier === 2 ? (row === 2 ? 1 : 0) : row];
}
export function describe(e: Effect): string {
  switch (e.kind) {
    case "gain":
      return `${e.n} ${LABEL[e.resource]}`;
    case "resource":
      return `${e.n} 自选资源`;
    case "influence":
      return `${e.n} 影响力`;
    case "group":
      return e.effects.map(describe).join(" ＋ ");
    case "choice":
      return e.effects.map(describe).join(" / ");
    case "pay":
      return `${e.n} ${LABEL[e.resource]} → ${describe(e.effect)}`;
    case "castle":
      return e.light
        ? "城内浅色行动"
        : e.color
          ? `${COLOR_NAME[e.color]}骰标行动`
          : "任意骰标行动";
    default:
      return LABEL[e.kind] + "行动";
  }
}
