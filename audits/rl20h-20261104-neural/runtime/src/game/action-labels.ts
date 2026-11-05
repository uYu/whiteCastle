import type { Action, Game, Option } from "./types.ts";
import { CLAN_NAME, COLOR_NAME, LABEL, describe, domainRow } from "./data.ts";
import { getDie, spaceName, spaceValue, visibleDomain } from "./engine.ts";

// Presentation only: the caller supplies an action already accepted by C++.
// This formatter never generates or filters legal actions.
export function formatAction(s: Game, action: Action): Option {
  const p = s.players[s.actor], task = s.pending[0];
  const option = (label: string, detail?: string): Option => ({ action, label, detail });
  switch (action.type) {
    case "draft": {
      const start = s.starts[action.index];
      return option(start.name + " · " + CLAN_NAME[start.action],
        describe(start.gain) + "；灯笼：" + describe(start.lantern) +
        (start.decree ? "；诏令：每次灯笼 +1 " + LABEL[start.decree] : ""));
    }
    case "place": {
      const die = getDie(s, action.color, action.side)!;
      const difference = die.value - spaceValue(action.space);
      return option(`${COLOR_NAME[action.color]} ${die.value} → ${spaceName(s, action.space)}`,
        `${difference >= 0 ? "+" : ""}${difference} 钱币${action.side === "left" ? " · 灯笼奖励" : ""}`);
    }
    case "choose":
      return option(task?.kind === "group" || task?.kind === "choice" ? describe(task.effects[action.index]) : "选择效果");
    case "garden": {
      const garden = s.gardens[action.index];
      return option(`${garden.name} · ${garden.cost} 粮食`, `${garden.points} 终局分 · ${describe(garden.effect)}`);
    }
    case "warrior": {
      const yard = s.yards[action.yard];
      return option(`${yard.cost} 铁演武场`, `倍率 ${yard.value} · ${yard.effects.map(describe).join(" ＋ ")}`);
    }
    case "gate": return option("谒见 · 派家臣到城门", "支付 2 钱币");
    case "climb":
      return option(`家臣 ${action.courtier + 1} → ${action.room === "daimyo" ? "大名居室" : spaceName(s, action.room)}`,
        `晋升 ${action.steps} 层 · ${action.steps === 1 ? 2 : 5} 珍珠母`);
    case "favor": return option(describe(s.daimyo.effects[action.index]));
    case "resource": return option(`获得 1 ${LABEL[action.resource]}`, `现有 ${p[action.resource]} / 7`);
    case "domain":
      return option(`${COLOR_NAME[action.color]}领地行`,
        visibleDomain(s, s.actor, action.color).map(describe).join(" ＋ ") + " → " + describe(domainRow(p.card, action.color)));
    case "castle": {
      const room = s.rooms[action.room];
      return option(`${room.name} · ${describe(room.card.rows[action.row])}`);
    }
    case "trade": return option(`${action.resource === "coin" ? 1 : 2} 印章 → 1 ${LABEL[action.resource]}`);
    case "pay":
      if (task?.kind === "pay") return option(`支付 ${task.n} ${LABEL[task.resource]}`, describe(task.effect));
      if (task?.kind === "overflow") return option("领取印章", "超出上限的印章会舍弃；可先兑换再领取");
      if (task?.kind === "influence") {
        const next = p.influence + 1, cost = next === 6 ? 1 : next === 11 ? 2 : next === 15 ? 3 : 0;
        return option(cost ? `支付 ${cost} 印章，跨过季节关卡` : "影响力前进 1 格", `剩余 ${task.n} 步`);
      }
      return option("确认支付");
    case "stop": return option(task?.kind === "court" ? "完成家臣行动" : task?.kind === "group" ? "跳过剩余效果" : "跳过此效果");
    case "next": return option("结算庭园，进入下一轮");
  }
}
