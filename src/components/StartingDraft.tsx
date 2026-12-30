import type { Action, Clan, Game, Option } from "../game/types.ts";
import { CLAN_NAME, LABEL, START_CARD, describe } from "../game/data.ts";
import { cardArt, startingArt } from "../game/art.ts";
import type { Inspection } from "./OriginalBoard.tsx";
import { useTabletop } from "./TabletopInteraction.tsx";

// Short play suggestions for the paired cards. Actual costs and legal moves
// remain with the rules core.
const openingTips: Record<string, Record<Clan, string>> = {
  pearl1: {
    courtier: "先谒见，再靠点灯攒晋升费用。",
    gardener: "先去低费庭园，点灯还能攒钱。",
    warrior: "可去一铁演武场，点灯还能攒钱。",
  },
  pearl2: {
    courtier: "自选两份珍珠母，可谒见并晋升。",
    gardener: "自选粮食，优先看低费庭园。",
    warrior: "选两份铁，离三铁演武场还差一份。",
  },
  pearl3: {
    courtier: "点灯补一份珍珠母，就够晋升一层。",
    gardener: "先补粮，钱币可留给庭园的付费行动。",
    warrior: "再补一份铁就能去三铁演武场。",
  },
  iron1: {
    courtier: "先谒见，晋升还差一份珍珠母。",
    gardener: "先补粮，点灯可为武士攒铁。",
    warrior: "点灯补铁，就够去三铁演武场。",
  },
  iron2: {
    courtier: "可谒见并晋升，点灯还能得印章。",
    gardener: "先补粮，点灯可攒印章换粮。",
    warrior: "可先派武士，再点灯攒铁和印章。",
  },
  iron3: {
    courtier: "自选两份珍珠母，可谒见并晋升。",
    gardener: "按目标庭园的费用选粮，余下可选铁。",
    warrior: "自选三份铁，可直接去三铁演武场。",
  },
  food1: {
    courtier: "钱币够谒见，点灯还能得分。",
    gardener: "自选粮食，点灯再得粮食和分数。",
    warrior: "选铁可先派武士，点灯还能得分。",
  },
  food2: {
    courtier: "先谒见，晋升还差一份珍珠母。",
    gardener: "先看低费庭园，点灯可补粮。",
    warrior: "再补一份铁就能去三铁演武场。",
  },
  food3: {
    courtier: "可先谒见，粮食留给庭园。",
    gardener: "可选花费四粮以内的庭园。",
    warrior: "印章可换一份铁，凑够三铁。",
  },
};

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
  const table = useTabletop();
  const preview = (card: Inspection) => ({
    ...table.tip(card.title, card.description, card.image),
    onClick: () => onInspect(card),
  });

  return (
    <div className="starting-draft">
      {options.map((option) => {
        if (option.action.type !== "draft") return null;
        const start = game.starts[option.action.index];
        const actionCard = START_CARD(start.action);
        const resource: Inspection = {
          title: `起始资源卡 · ${start.name}`,
          image: startingArt(start.id),
          effects: [start.gain, start.lantern],
          description: `开局领取 ${describe(start.gain)}。每次灯笼获得 ${describe(start.lantern)}。${start.decree ? `诏令让你每次点灯额外获得 1 ${LABEL[start.decree]}。` : ""}`,
        };
        const action: Inspection = {
          title: actionCard.name,
          image: cardArt(actionCard.id),
          effects: [actionCard.rows[0]],
          description: `个人领地三行的初始行动都是${CLAN_NAME[start.action]}行动。旧卡翻入灯笼区后，每次获得 1 影响力。`,
        };
        const label = `${start.name} · ${CLAN_NAME[start.action]}`;
        return (
          <article className="draft-pair" key={start.id} aria-label={label}>
            <h3>{label}</h3>
            <div className="draft-pair-images">
              <button
                type="button"
                aria-label={`查看资源卡：${start.name}`}
                {...preview(resource)}
              >
                <img
                  src={resource.image}
                  alt={`${start.name} · 起始资源卡原图`}
                  draggable={false}
                />
              </button>
              <button
                type="button"
                aria-label={`查看行动卡：${CLAN_NAME[start.action]}`}
                {...preview(action)}
              >
                <img
                  src={action.image}
                  alt={`${CLAN_NAME[start.action]} · 起始行动卡原图`}
                  draggable={false}
                />
              </button>
            </div>
            <p className="draft-pair-tip">{openingTips[start.id]?.[start.action]}</p>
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
