import { ArrowLeft, Crown, House, RotateCcw } from "lucide-react";
import { ranking, score, total } from "../game/runtime.ts";
import type { Game } from "../game/types.ts";
import { Crest } from "./Art.tsx";

export function ScoreCard({
  game,
  onReturn,
  onMenu,
  onNew,
}: {
  game: Game;
  onReturn: () => void;
  onMenu: () => void;
  onNew: () => void;
}) {
  const finished = game.phase === "over";
  const [winner] = ranking(game);
  const scores = game.players.map((_, i) => score(game, i));
  const totals = game.players.map((_, i) => total(game, i));
  const difference = Math.abs(totals[0] - totals[1]);
  const scale = Math.max(1, ...scores.flatMap(Object.values));
  const clan = (i: number) => (
    <th scope="col" className={game.players[i].human ? "jade" : "vermilion"}>
      <span>
        <Crest red={!game.players[i].human} size={21} />
        {game.players[i].name} · {game.players[i].human ? "你" : "AI"}
      </span>
      <strong>{totals[i]}</strong>
    </th>
  );
  const points = (key: string, i: number) => (
    <td className={game.players[i].human ? "jade" : "vermilion"}>
      <div>
        <b>{scores[i][key]}</b>
        <span aria-hidden="true">
          <i style={{ width: `${(scores[i][key] / scale) * 100}%` }} />
        </span>
      </div>
    </td>
  );
  return (
    <section className="score-card">
      <table aria-label="双方逐项计分明细">
        <thead>
          <tr>
            {clan(0)}
            <th className="outcome">
              {finished && <Crown size={19} aria-hidden="true" />}
              <strong>
                {finished
                  ? game.players[winner].human
                    ? "你赢了"
                    : "AI 获胜"
                  : "预计总分"}
              </strong>
              <small>
                {difference
                  ? `相差 ${difference} 分`
                  : finished
                    ? "同分 · 先手胜"
                    : "平分"}
              </small>
            </th>
            {clan(1)}
          </tr>
        </thead>
        <tbody>
          {Object.keys(scores[0]).map((key) => (
            <tr key={key}>
              {points(key, 0)}
              <th scope="row">{key}</th>
              {points(key, 1)}
            </tr>
          ))}
        </tbody>
      </table>
      {finished ? (
        <footer>
          <button onClick={onReturn}>
            <ArrowLeft size={15} />
            回到本局
          </button>
          <button onClick={onMenu}>
            <House size={15} />
            返回主菜单
          </button>
          <button className="primary" onClick={onNew}>
            <RotateCcw size={15} />
            新开一局
          </button>
        </footer>
      ) : (
        <p>根据当前局面估算，武士分数会随城内家臣人数变化。</p>
      )}
    </section>
  );
}
