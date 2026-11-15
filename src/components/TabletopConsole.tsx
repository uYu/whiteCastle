import type { Color, Game, Option } from "../game/types.ts";
import { COLORS, COLOR_NAME } from "../game/data.ts";
import { DieFace, Glyph } from "./Art.tsx";

type Selection = { color: Color; side: "left" | "right" } | null;

export function TurnSteps({ step }: { step: number }) {
  return (
    <ol className="turn-steps" aria-label="骰子行动流程">
      {["拿骰子", "放置", "执行行动"].map((label, i) => (
        <li
          key={label}
          className={step === i + 1 ? "current" : step > i + 1 ? "done" : ""}
          aria-current={step === i + 1 ? "step" : undefined}
        >
          <span>{i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

export function DiceBridges({
  game,
  options,
  selected,
  enabled,
  onSelect,
}: {
  game: Game;
  options: Option[];
  selected: Selection;
  enabled: boolean;
  onSelect: (selection: NonNullable<Selection>) => void;
}) {
  return (
    <div className="console-bridges" aria-label="桥上骰子">
      <div className="bridge-caption">
        <Glyph kind="lantern" size={19} />
        <span>左端取骰，额外触发灯笼奖励</span>
      </div>
      {COLORS.map((color) => (
        <div className={`console-bridge bridge-${color}`} key={color}>
          <span className="bridge-emblem" title={`${COLOR_NAME[color]}桥`}>
            <Glyph kind="lantern" size={25} />
          </span>
          <div className="console-bridge-dice">
            {[0, 1, 2].map((position) => {
              const die = game.bridges[color].find(
                (d) => d.position === position,
              );
              // Availability comes exclusively from the C++ legal-action list.
              const action =
                die &&
                options.find(
                  (option) =>
                    option.action.type === "place" &&
                    option.action.color === color &&
                    (option.action.side === "left"
                      ? game.bridges[color][0]?.id
                      : game.bridges[color].at(-1)?.id) === die.id,
                )?.action;
              const side = action?.type === "place" ? action.side : null;
              const chosen =
                !!die &&
                selected?.color === color &&
                (selected.side === "left"
                  ? game.bridges[color][0]?.id
                  : game.bridges[color].at(-1)?.id) === die.id;
              return (
                <button
                  key={position}
                  className={`console-die ${chosen ? "chosen" : ""} ${die ? "" : "empty"}`}
                  disabled={!enabled || !side}
                  aria-pressed={chosen}
                  aria-label={
                    die
                      ? `行动面板：${COLOR_NAME[color]}桥${side === "left" ? "左端" : side === "right" ? "右端" : "中间"} ${die.value} 点${position === 0 ? "，灯笼奖励" : ""}`
                      : `${COLOR_NAME[color]}桥空位`
                  }
                  onClick={() => side && onSelect({ color, side })}
                >
                  {die ? (
                    <DieFace color={color} value={die.value} size={62} />
                  ) : (
                    <span className="empty-bridge-slot" />
                  )}
                </button>
              );
            })}
          </div>
          <span className="bridge-name">{COLOR_NAME[color]}</span>
        </div>
      ))}
      <p className="bridge-footnote">每座桥仅可拿取当前两端的骰子</p>
    </div>
  );
}

export function TurnReference({
  game,
  selected,
  step,
}: {
  game: Game;
  selected: Selection;
  step: number;
}) {
  const die = selected
    ? selected.side === "left"
      ? game.bridges[selected.color][0]
      : game.bridges[selected.color].at(-1)
    : undefined;
  const descriptions = [
    die
      ? `${COLOR_NAME[die.color]} ${die.value} 点 · ${selected?.side === "left" ? "触发灯笼奖励" : "右端取骰"}`
      : "从任意一座桥的左端或右端选择骰子。",
    "点击版图上发光的骰位，按点数差额结算钱币。",
    "先领取收益，再执行卡牌行动与连锁奖励。",
  ];
  return (
    <>
      {["拿取骰子", "放置骰子", "执行行动"].map((title, i) => (
        <section
          className={`turn-reference ${step === i + 1 ? "is-current" : ""}`}
          key={title}
        >
          <h2>
            <span>{i + 1}</span>
            {title}
            <small>{step === i + 1 ? "当前步骤" : "行动指引"}</small>
          </h2>
          <div className="reference-body">
            <div className="reference-art">
              {i === 0 ? (
                <DieFace
                  value={die?.value ?? 3}
                  color={die?.color ?? "coral"}
                  size={49}
                />
              ) : (
                <Glyph kind={i === 1 ? "coin" : "gardener"} size={46} />
              )}
            </div>
            <p>{descriptions[i]}</p>
          </div>
          <div className="reference-note">
            {i === 0
              ? "左端 · 灯笼收益"
              : i === 1
                ? "骰子点数 − 骰位基准 = 钱币差额"
                : "每次完整骰子行动结束后确认"}
          </div>
        </section>
      ))}
    </>
  );
}
