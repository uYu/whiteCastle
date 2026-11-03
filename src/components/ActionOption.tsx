import type { Game, Option } from "../game/types.ts";
import { DieFace, EffectLine, Glyph } from "./Art.tsx";
import { getDie, spaceName, spaceValue } from "../game/engine.ts";

// Use the same card symbols in every place that offers a chain choice.
export function ActionOption({ game, option }: { game: Game; option: Option }) {
  const task = game.pending[0];
  const action = option.action;
  if (action.type === "place") {
    const die = getDie(game, action.color, action.side)!;
    const difference = die.value - spaceValue(action.space);
    return (
      <span className="action-symbol-option placement-symbols">
        <span className="effect-line">
          <small>{action.side === "left" ? "左端" : "右端"}</small>
          <DieFace color={action.color} value={die.value} size={36} />
          <i>→</i>
          {action.space === "well" ? (
            <>
              <Glyph kind="well" size={30} />
              <span>御菊井</span>
            </>
          ) : action.space.startsWith("domain-") ? (
            <>
              <Glyph kind="domain" size={30} />
              <span>领地行</span>
            </>
          ) : (
            <span>{spaceName(game, action.space)}</span>
          )}
        </span>
        <span className="effect-line placement-coin-change">
          <b>
            {difference >= 0 ? "+" : ""}
            {difference}
          </b>
          <Glyph kind="coin" size={26} />
          {action.side === "left" && (
            <>
              <i>＋</i>
              <Glyph kind="lantern" size={26} />
            </>
          )}
        </span>
      </span>
    );
  }
  if (action.type === "domain")
    return (
      <span className="effect-line">
        <Glyph kind={`${action.color}-die`} size={30} />
        <i>→</i>
        <Glyph kind="domain" size={30} />
      </span>
    );
  if (action.type === "castle")
    return (
      <span className="action-symbol-option">
        <EffectLine
          effect={game.rooms[action.room].card.rows[action.row]}
          compact
        />
        <small>{game.rooms[action.room].name}</small>
      </span>
    );
  if (
    action.type === "choose" &&
    (task?.kind === "group" || task?.kind === "choice")
  )
    return <EffectLine effect={task.effects[action.index]} compact />;
  if (action.type === "pay" && task?.kind === "pay")
    return <EffectLine effect={task} compact />;
  if (action.type === "gate")
    return (
      <span className="action-symbol-option">
        <EffectLine
          effect={{
            kind: "pay",
            resource: "coin",
            n: 2,
            effect: { kind: "courtier" },
          }}
          compact
        />
        <small>派家臣到城门</small>
      </span>
    );
  if (action.type === "climb")
    return (
      <span className="action-symbol-option">
        <span className="effect-line">
          <EffectLine
            effect={{
              kind: "gain",
              resource: "pearl",
              n: action.steps === 1 ? 2 : 5,
            }}
            compact
          />
          <i>→</i>
          <EffectLine effect={{ kind: "courtier" }} compact />
        </span>
        <small>
          {option.label} · 晋升 {action.steps} 层
        </small>
      </span>
    );
  return <>{option.label}</>;
}
