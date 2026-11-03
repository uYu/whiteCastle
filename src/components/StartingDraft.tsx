import { Search } from "lucide-react";
import type { Action, Game, Option } from "../game/types.ts";
import { CLAN_NAME, START_CARD, describe } from "../game/data.ts";
import { cardArt, startingArt } from "../game/art.ts";
import type { Inspection } from "./OriginalBoard.tsx";
import { EffectLine, Glyph } from "./Art.tsx";

export function StartingDraft({
  game,
  options,
  enabled,
  onAction,
  onInspect,
}: {
  game: Game;
  options: Option[];
  enabled: boolean;
  onAction: (action: Action) => void;
  onInspect: (inspection: Inspection) => void;
}) {
  return (
    <div className="starting-draft">
      <p className="draft-instruction">
        每组包含两张牌。点击牌面放大，选好后点击“选择这组”。
      </p>
      {options.map((option) => {
        if (option.action.type !== "draft") return null;
        const start = game.starts[option.action.index];
        const actionCard = START_CARD(start.action);
        const label = `${start.name} · ${CLAN_NAME[start.action]}`;
        return (
          <article className="draft-pair" key={start.id} aria-label={label}>
            <h3>{label}</h3>
            <div className="draft-pair-images">
              <button
                type="button"
                aria-label={`查看资源卡：${start.name}`}
                onClick={() =>
                  onInspect({
                    title: `起始资源卡 · ${start.name}`,
                    image: startingArt(start.id),
                    effects: [start.gain, start.lantern],
                    description: `开局领取：${describe(start.gain)}。翻面后每次灯笼：${describe(start.lantern)}。${start.decree ? "另获得一张诏令卡。" : ""}`,
                  })
                }
              >
                <img
                  src={startingArt(start.id)}
                  alt={`${start.name} · 起始资源卡原图`}
                  draggable={false}
                />
                <span>
                  资源卡 <Search size={12} />
                </span>
              </button>
              <button
                type="button"
                aria-label={`查看行动卡：${CLAN_NAME[start.action]}`}
                onClick={() =>
                  onInspect({
                    title: actionCard.name,
                    image: cardArt(actionCard.id),
                    effects: [actionCard.rows[0]],
                    description: `个人领地三行的初始行动都是${CLAN_NAME[start.action]}行动。旧卡翻入灯笼区后，每次获得 1 影响力。`,
                  })
                }
              >
                <img
                  src={cardArt(actionCard.id)}
                  alt={`${CLAN_NAME[start.action]} · 起始行动卡原图`}
                  draggable={false}
                />
                <span>
                  行动卡 <Search size={12} />
                </span>
              </button>
            </div>
            <div className="draft-pair-summary">
              <span className="draft-summary-label">开局领取</span>
              <EffectLine effect={start.gain} compact />
              <span className="draft-summary-label">
                <Glyph kind="lantern" size={14} />
                灯笼
              </span>
              <span className="draft-lantern-summary">
                <EffectLine effect={start.lantern} compact />
                {start.decree && (
                  <>
                    <i>＋诏令</i>
                    <Glyph kind={start.decree} size={17} />
                  </>
                )}
              </span>
            </div>
            <button
              type="button"
              className="draft-select-pair"
              aria-label={`选择这组：${label}`}
              disabled={!enabled}
              onClick={() => onAction(option.action)}
            >
              选择这组
            </button>
          </article>
        );
      })}
    </div>
  );
}
