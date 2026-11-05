import type { Effect } from "./types.ts";
import { E, G, I } from "./data.ts";

export type YardFace = { id: string; effect: Effect };
// Base-game faces only. The any-member / two-resource tile is Promo 1.
export const BLUE_YARD_FACES: YardFace[] = [
  { id: "yard-blue-domain", effect: E("domain") },
  { id: "yard-blue-coral", effect: { kind: "castle", color: "coral" } },
  { id: "yard-blue-black", effect: { kind: "castle", color: "black" } },
  { id: "yard-blue-white", effect: { kind: "castle", color: "white" } },
  { id: "yard-blue-any-die", effect: { kind: "castle" } },
  { id: "yard-blue-warrior", effect: E("warrior") },
  { id: "yard-blue-gardener", effect: E("gardener") },
  { id: "yard-blue-courtier", effect: E("courtier") },
];
export const YELLOW_YARD_FACES: YardFace[] = [
  {
    id: "yard-yellow-light-action",
    effect: { kind: "castle", light: true, color: undefined },
  },
  { id: "yard-yellow-influence-2", effect: I(2) },
  { id: "yard-yellow-points-2", effect: G("point", 2) },
  { id: "yard-yellow-coins-5", effect: G("coin", 5) },
  { id: "yard-yellow-food-3", effect: G("food", 3) },
  { id: "yard-yellow-well", effect: E("well") },
  { id: "yard-yellow-seals-2", effect: G("seal", 2) },
  { id: "yard-yellow-pearl-3", effect: G("pearl", 3) },
];
function effectKey(effect: Effect) {
  if (effect.kind === "castle")
    return `castle:${effect.color ?? "any"}:${!!effect.light}`;
  if (effect.kind === "gain") return `gain:${effect.resource}:${effect.n}`;
  if (effect.kind === "influence") return `influence:${effect.n}`;
  return effect.kind;
}
export function yardFaceFor(effect: Effect) {
  return [...BLUE_YARD_FACES, ...YELLOW_YARD_FACES].find(
    (face) => effectKey(face.effect) === effectKey(effect),
  );
}
