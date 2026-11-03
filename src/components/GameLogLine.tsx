import { DieFace, Glyph } from "./Art.tsx";
import type { Color } from "../game/types.ts";

const colors: Record<string, Color> = {
  珊瑚: "coral",
  墨黑: "black",
  象牙: "white",
};
const names: Record<Color, string> = {
  coral: "红色",
  black: "黑色",
  white: "白色",
};

// Preserve replay text, while showing dice visually in the activity feed.
export function GameLogLine({ text }: { text: string }) {
  return (
    <>
      {text.split(/((?:珊瑚|墨黑|象牙)(?:\s[1-6])?)/g).map((part, index) => {
        const match = /^(珊瑚|墨黑|象牙)(?:\s([1-6]))?$/.exec(part);
        if (!match) return part;
        const color = colors[match[1]];
        return (
          <span
            className="inline-die-symbol"
            key={index}
            role="img"
            aria-label={`${names[color]}${match[2] ?? ""}点骰子`}
          >
            {match[2] ? (
              <DieFace color={color} value={Number(match[2])} size={24} />
            ) : (
              <Glyph kind={`${color}-die`} size={24} />
            )}
          </span>
        );
      })}
    </>
  );
}
