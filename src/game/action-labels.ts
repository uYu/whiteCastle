import type { Action, BlockedCost, Game, Option, Save } from "./types.ts";
import { CLAN_NAME, COLOR_NAME, LABEL, describe, domainRow } from "./data.ts";
import { getDie, spaceName, spaceValue, visibleDomain } from "./engine.ts";

const roundNames = ["一", "二", "三"];

export function blockedGuidance(game: Game, costs: BlockedCost[]) {
  const task = game.pending[0];
  const player = game.players[game.actor];
  const lines: string[] = [];
  function shortage(prefix: string, cost: BlockedCost) {
    const { resource, required, exchangeSeals } = cost;
    const have = player[resource];
    const name = LABEL[resource];
    lines.push(`${prefix}需要 ${required} ${name}，现有 ${have}，还差 ${required - have}。`);
    if (exchangeSeals)
      lines.push(`可在下方用 ${exchangeSeals} 枚印章兑换 ${required - have} ${name}。`);
  }
  switch (task?.kind) {
    case "gardener":
    case "warrior":
      if (costs.length) shortage(task.kind === "gardener" ? "可去的庭园至少" : "派武士至少", costs[0]);
      else lines.push(`没有待命的${CLAN_NAME[task.kind]}，已全部派出。`);
      break;
    case "court": {
      const gate = costs.find(c => c.resource === "coin");
      const climb = costs.find(c => c.resource === "pearl");
      if (gate) shortage("谒见", gate);
      else if (task.gate) lines.push("没有待命家臣可派往城门。");
      if (climb) shortage("晋升至少", climb);
      else if (task.climb) lines.push(player.courtiers.length
        ? "已派出的家臣都在大名居室，无法继续晋升。"
        : "还没有家臣入城，须先谒见才能晋升。");
      break;
    }
    case "pay":
      if (costs.length) shortage(describe(task.effect), costs[0]);
      break;
    case "domain": lines.push("本次行动已用过所有领地行，不能重复激活。"); break;
    case "castle": lines.push(`城内没有符合条件的${task.color ? COLOR_NAME[task.color] + "骰标" : ""}${task.light ? "浅色" : ""}牌行。`); break;
    case "favor": lines.push("大名居室的恩惠位已满。"); break;
  }
  return lines.length ? lines : ["当前没有可执行的选项。"];
}

// The core already advanced when the player is still reviewing an action.
export function displayedProgress(
  game: Pick<Game, "round" | "turn" | "phase">,
  review?: Save["pendingConfirmation"],
) {
  const round = game.round - (review?.kind === "round" && game.phase === "turn" ? 1 : 0);
  const turn = review?.kind === "round" ? 6 : game.turn - (review ? 1 : 0);
  const phase = review ? "resolve" : game.phase;
  const dice = (round - 1) * 3 + Math.min(3, Math.floor(turn / 2) + 1);
  return {
    heading: roundLabel({ round, turn, phase }),
    counter: phase === "over" ? "終" : String(dice).padStart(2, "0"),
  };
}

export function roundLabel(s: Pick<Game, "round" | "turn" | "phase">) {
  if (s.phase === "draft") return "开局选牌";
  const round = `第${roundNames[s.round - 1]}大轮`;
  if (s.phase === "over") return `${round} · 终局`;
  if (s.phase === "round" || s.turn === 6) return `${round} · 轮末结算`;
  // The C++ turn counter advances after each player's entire action chain.
  return `${round} · 第${roundNames[Math.floor(s.turn / 2)]}小轮`;
}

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
    case "stop":
      if (task?.kind === "court") return option("完成家臣行动");
      if (task?.kind === "influence") return option("停止本次前进");
      return option(task?.kind === "group" ? "放弃本组全部剩余效果" : "跳过此效果");
    case "next": return option("结算庭园，进入下一轮");
  }
}
