import aspects from "./art-aspects.json";
// Original component faces referenced by the user-provided Ludex guide.
export const art = (name: string) =>
  `${import.meta.env.BASE_URL}art/original/${name}.webp`;
export function cardArt(id: string): string {
  if (/^s\d+$/.test(id)) return art("steward-" + id.slice(1));
  if (/^d\d+$/.test(id)) return art("diplomat-" + id.slice(1));
  return art("start-action-" + id.replace("start-", ""));
}
export const gardenArt = (id: string) =>
  art(id.replace(/^(stone|plant)(\d+)$/, "garden-$1-$2"));
export const startingArt = (id: string) =>
  art(id.replace(/^(pearl|iron|food)(\d+)$/, "start-res-$1-$2"));
export const startingBack = (id: string) =>
  `start-res-${id.replace(/\d+$/, "")}-back`;
export const actionBack = (tier: number) =>
  tier === 0
    ? "start-action-back"
    : tier === 1
      ? "steward-back"
      : "diplomat-back";

export function artAspect(name: string) {
  return (aspects as Record<string, number>)[name] ?? 1;
}
