import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { LABEL } from "../game/data.ts";
import type { Action, Player, Resource } from "../game/types.ts";
import { Glyph } from "./Art.tsx";

const resources = ["food", "iron", "pearl"] as const;
export type ResourceAction = Extract<Action, { type: "resource" }>;

export function ResourcePicker({
  count,
  room,
  player,
  onConfirm,
}: {
  count: number;
  room: Record<Resource, number>;
  player: Player;
  onConfirm: (actions: ResourceAction[]) => void;
}) {
  const [picked, setPicked] = useState({ food: 0, iron: 0, pearl: 0 });
  const limit = Math.min(count, room.food + room.iron + room.pearl);
  const remaining = limit - picked.food - picked.iron - picked.pearl;
  return (
    <section className="resource-picker" aria-label="分配任意资源">
      <header>
        <strong>任选 {count} 个资源</strong>
        <span aria-live="polite">
          {remaining ? `还可选 ${remaining} 个` : "已选好"}
        </span>
      </header>
      {limit < count && (
        <small>仓库仅能再放 {limit} 个，超出部分自动放弃。</small>
      )}
      {resources.map((r) => (
        <div key={r}>
          <span>
            <Glyph kind={r} size={23} />
            {LABEL[r]}
          </span>
          <small>
            {player[r]} → {player[r] + picked[r]}
          </small>
          <button
            aria-label={`减少${LABEL[r]}`}
            disabled={!picked[r]}
            onClick={() => setPicked({ ...picked, [r]: picked[r] - 1 })}
          >
            <Minus size={16} />
          </button>
          <b>{picked[r]}</b>
          <button
            aria-label={`增加${LABEL[r]}`}
            disabled={!remaining || picked[r] >= room[r]}
            onClick={() => setPicked({ ...picked, [r]: picked[r] + 1 })}
          >
            <Plus size={16} />
          </button>
        </div>
      ))}
      <button
        className="primary"
        disabled={!!remaining || !limit}
        onClick={() =>
          onConfirm(
            resources.flatMap((resource) =>
              Array.from({ length: picked[resource] }, (): ResourceAction => ({
                type: "resource",
                resource,
              })),
            ),
          )
        }
      >
        确认领取 {limit} 个资源
      </button>
    </section>
  );
}
