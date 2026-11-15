import type { Action, Clan, Game, Option } from "./types.ts";
import {
  CLAN_NAME,
  DIPLOMATS,
  STARTING,
  START_CARD,
  STEWARDS,
} from "./data.ts";
export type HeldPiece = { kind: Clan; index: number | null };
// Map legal UI choices back to the printed rows of their source card.
export function roomRowActions(game: Game, room: number, options: Option[]) {
  const card = game.rooms[room].card;
  const task = game.pending[0];
  return options.flatMap<{ row: number; action: Action; label: string }>(({ action, label }) => {
    if (action.type === "castle" && action.room === room)
      return [{ row: action.row, action, label }];
    if (
      action.type === "choose" &&
      ((task?.kind === "choice" && task.room === room) ||
        (task?.kind === "group" &&
          task.label === `${game.rooms[room].name} · 行动顺序`))
    ) {
      const effect = task.effects[action.index];
      return card.rows.flatMap((row, index) =>
        JSON.stringify(row) === JSON.stringify(effect)
          ? [{ row: index, action, label }]
          : [],
      );
    }
    return [];
  });
}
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
