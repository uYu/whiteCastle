import type { SearchEngine } from "./search-engines.ts";
export type Resource = "food" | "iron" | "pearl";
export type Color = "coral" | "black" | "white";
export type Clan = "courtier" | "gardener" | "warrior";
export type Currency = Resource | "coin" | "seal" | "point";
export type BlockedCost = { resource: Currency; required: number; exchangeSeals: number };
export type Effect =
  | { kind: "gain"; resource: Currency; n: number }
  | { kind: "resource"; n: number }
  | { kind: "influence"; n: number }
  | {
      kind: "lantern" | "well" | "gardener" | "warrior" | "courtier" | "domain";
    }
  | { kind: "castle"; color?: Color; light?: boolean }
  | { kind: "group"; effects: Effect[]; label?: string }
  | { kind: "choice"; effects: Effect[]; label?: string; room?: number }
  | { kind: "pay"; resource: "coin" | "seal"; n: number; effect: Effect };
export type Card = {
  id: string;
  name: string;
  tier: 0 | 1 | 2;
  rows: Effect[];
  lantern: Effect;
  removed?: boolean;
};
export type Garden = {
  id: string;
  name: string;
  type: "stone" | "plant";
  cost: number;
  points: number;
  effect: Effect;
  bridge: Color;
};
export type Starting = {
  id: string;
  name: string;
  gain: Effect;
  lantern: Effect;
  decree?: Currency;
  action: Clan;
};
export type Die = { id: string; value: number; color: Color; position: number };
export type Courtier = { floor: number; room: string };
export type Player = {
  name: string;
  human: boolean;
  food: number;
  iron: number;
  pearl: number;
  coin: number;
  seal: number;
  point: number;
  influence: number;
  arrival: number;
  courtiers: Courtier[];
  gardeners: number[];
  warriors: number[];
  card: Card;
  lanterns: Effect[];
  start: string;
  turns: number;
};
export type Room = {
  id: string;
  floor: 1 | 2;
  name: string;
  card: Card;
  colors: Color[];
};
export type Yard = { cost: number; value: number; effects: Effect[] };
export type Task =
  | Effect
  | { kind: "court"; gate: boolean; climb: boolean }
  | { kind: "favor" }
  | { kind: "overflow"; n: number }
  | { kind: "actor"; player: number }
  | { kind: "refillRoom"; room: number }
  | { kind: "endTurn" | "endRound" };
export type Config = {
  seed: number;
  difficulty: "easy" | "normal" | "hard";
  aiEngine?: SearchEngine;
  humanFirst: boolean;
  yardSetup?: "random" | "intro";
  dieSetup?: "random-v1";
  confirmRewardsAfterStep?: number;
};
export type Game = {
  version: 1;
  config: Config;
  rng: number;
  round: number;
  phase: "draft" | "turn" | "resolve" | "round" | "over";
  players: Player[];
  order: number[];
  actor: number;
  turn: number;
  rooms: Room[];
  decks: Card[][];
  daimyo: { id: number; effects: Effect[]; taken: (number | null)[] };
  gardens: Garden[];
  yards: Yard[];
  bridges: Record<Color, Die[]>;
  occupied: Record<string, Die>;
  well: Effect[];
  starts: Starting[];
  draftOrder: number[];
  pending: Task[];
  domainUsed: Color[];
  log: string[];
  steps: number;
  clock: number;
};
export type Action =
  | { type: "draft"; index: number }
  | { type: "place"; color: Color; side: "left" | "right"; space: string }
  | { type: "choose"; index: number }
  | { type: "garden"; index: number }
  | { type: "warrior"; yard: number }
  | { type: "gate" }
  | { type: "climb"; courtier: number; steps: number; room: string }
  | { type: "favor"; index: number }
  | { type: "resource"; resource: Resource }
  | { type: "domain"; color: Color }
  | { type: "castle"; room: number; row: number }
  | { type: "trade"; resource: Resource | "coin" }
  | { type: "pay" | "stop" | "next" };
export type Option = { action: Action; label: string; detail?: string };
export type Save = {
  version: 1;
  rulesVersion: 2;
  config: Config;
  actions: Action[];
  undoStart?: number;
  pendingConfirmation?: { start: number; end: number; kind?: "round" };
};
