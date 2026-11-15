import type { Action, Game } from "./types.ts";
import { domainRow } from "./data.ts";
import { roomRowActions } from "./tabletop.ts";

// Presentation-only coordinates for an already executed action, from its snapshot.
export function reviewCardRows(before: Game, action: Action) {
  if (action.type === "castle")
    return { room: action.room, player: null, rows: [action.row] };
  if (action.type === "domain") {
    const card = before.players[before.actor].card;
    return {
      room: null,
      player: before.actor,
      rows: [card.rows.indexOf(domainRow(card, action.color))],
    };
  }
  const task = before.pending[0];
  if (action.type === "choose" && task?.kind === "choice" && task.room !== undefined)
    return {
      room: task.room,
      player: null,
      rows: roomRowActions(before, task.room, [{ action, label: "" }]).map((r) => r.row),
    };
  if (action.type === "choose" && task?.kind === "group") {
    const room = before.rooms.findIndex(
      (room) => task.label === `${room.name} · 行动顺序`,
    );
    if (room >= 0) {
      const effect = task.effects[action.index];
      return {
        room,
        player: null,
        rows: before.rooms[room].card.rows.flatMap((row, index) =>
          JSON.stringify(row) === JSON.stringify(effect) ? [index] : [],
        ),
      };
    }
  }
  return null;
}
