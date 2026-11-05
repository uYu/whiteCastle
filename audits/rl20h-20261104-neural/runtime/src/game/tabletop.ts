import type { Action, Clan, Game, Option } from "./types.ts";
import {
  CLAN_NAME,
  DIPLOMATS,
  STARTING,
  START_CARD,
  STEWARDS,
} from "./data.ts";
export type HeldPiece = { kind: Clan; index: number | null };
export function pieceActions(piece: HeldPiece, options: Option[]): Action[] {
  return options
    .map((o) => o.action)
    .filter((a) =>
      piece.kind === "courtier"
        ? piece.index === null
          ? a.type === "gate"
          : a.type === "climb" && a.courtier === piece.index
        : piece.kind === "gardener"
          ? a.type === "garden"
          : a.type === "warrior",
    );
}
export function pieceKey(piece: HeldPiece) {
  return `${piece.kind}-${piece.index ?? "reserve"}`;
}
export function actionKey(action: Action) {
  return JSON.stringify(action);
}
export function lanternHistory(game: Game, index: number) {
  const player = game.players[index],
    starting = STARTING.find((c) => c.name === player.start),
    catalog = [...STEWARDS, ...DIPLOMATS];
  const setup = game.log.find(
    (line) => line.startsWith(`${player.name}选择`) && line.includes(" / "),
  );
  const clan = (["courtier", "gardener", "warrior"] as Clan[]).find((kind) =>
    setup?.endsWith(` / ${CLAN_NAME[kind]}`),
  );
  const acquired = game.log
    .filter((line) => line.startsWith(`${player.name}取得`))
    .map((line) =>
      catalog.find((card) =>
        line.startsWith(`${player.name}取得${card.name}，`),
      ),
    )
    .filter((card) => card !== undefined);
  const retired = [...(clan ? [START_CARD(clan)] : []), ...acquired].slice(
    0,
    acquired.length,
  );
  return { starting, retired };
}
