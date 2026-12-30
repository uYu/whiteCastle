import type { Action, Clan, Game, Option } from "./types.ts";
import {
  CLAN_NAME,
  DIPLOMATS,
  STARTING,
  START_CARD,
  STEWARDS,
} from "./data.ts";
export type HeldPiece = { kind: Clan; index: number | null };

// Bypass a one-item ordering menu, never a payment or a deployment.
export function singleRewardSelection(game: Game, actions: Action[]) {
  const task = game.pending[0];
  if (!game.players[game.actor].human ||
      (task?.kind !== "group" && task?.kind !== "choice") ||
      task.effects.length !== 1 || task.effects[0].kind === "pay") return null;
  return actions.find(action => action.type === "choose") ?? null;
}

// Only an explicit click on a printed cost authorizes that payment. A free
// reward can also reveal a payment (e.g. an influence gate) further down.
export function printedPayment(game: Game, action: Action) {
  const task = game.pending[0];
  const effect =
    action.type === "choose" && (task?.kind === "group" || task?.kind === "choice")
      ? task.effects[action.index]
      : action.type === "castle"
        ? game.rooms[action.room].card.rows[action.row]
        : undefined;
  return effect?.kind === "pay" ? effect : undefined;
}

export function linkedPayment(
  before: Game,
  action: Action,
  after: Game,
  legalActions: (game: Game) => Action[],
) {
  const printed = printedPayment(before, action);
  const task = after.pending[0];
  if (!printed || !before.players[before.actor].human ||
      after.actor !== before.actor || task?.kind !== "pay" ||
      task.n !== printed.n || task.resource !== printed.resource) return;
  return legalActions(after).find((a) => a.type === "pay");
}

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
// A room can be reached from different floors at different costs.
export function roomClimbs(options: Option[], room: string, held: HeldPiece | null = null) {
  return options.flatMap(({ action, label, detail }) =>
    action.type === "climb" && action.room === room &&
      (!held || (held.kind === "courtier" && held.index === action.courtier))
      ? [{ action, label, detail }]
      : [],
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
