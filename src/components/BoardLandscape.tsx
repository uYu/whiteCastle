import { memo, useId } from "react";
import { art } from "../game/art.ts";

// Each panel uses the same coordinate system for its artwork and hit areas.
// Measurements are in the printed board's 1600 × 866 reference pixels.
const width = 1600,
  height = 976;
const rails = "M0 190H1600M374 190V976M374 408H1600M374 626H1600M374 844H1600";
type Rect = [number, number, number, number];
function panel([sx, sy, sw, sh]: Rect, [x, y, w, h]: Rect) {
  const dx = (value: number) => ((value * w) / sw / width) * 100;
  const dy = (value: number) => ((value * h) / sh / height) * 100;
  return {
    frame: { x, y, width: w, height: h, viewBox: [sx, sy, sw, sh].join(" ") },
    at(left: number, top: number, size?: number, depth?: number) {
      return {
        left: (100 * x) / width + dx(left - sx) + "%",
        top: (100 * y) / height + dy(top - sy) + "%",
        ...(size !== undefined && { width: dx(size) + "%" }),
        ...(depth !== undefined && { height: dy(depth) + "%" }),
      };
    },
  };
}

export const landscape = {
  track: panel([0, 0, 1600, 190], [0, 0, 1600, 190]),
  bridges: panel([0, 190, 320, 676], [0, 190, 374, 786]),
  upper: panel([615, 190, 985, 188], [374, 190, 1226, 218]),
  middle: panel([590, 378, 1010, 179], [374, 408, 1226, 218]),
  lower: panel([531, 557, 1069, 179], [374, 626, 1226, 218]),
  foot: panel([396, 736, 1204, 130], [374, 844, 1226, 132]),
};

export const BoardLandscape = memo(function BoardLandscape() {
  const id = useId();
  return (
    <svg
      className="original-board-background"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="姬路城主版图：三桥、庭园、城楼、演武场和岁时轨道"
    >
      <defs>
        <image id={id} href={art("board-main")} width="1600" height="866" />
      </defs>
      {Object.entries(landscape).map(([name, { frame }]) => (
        <svg key={name} {...frame} preserveAspectRatio="none" overflow="hidden">
          <use href={`#${id}`} />
        </svg>
      ))}
      <g fill="none">
        <path d={rails} stroke="#54432c" strokeWidth="6" />
        <path d={rails} stroke="#dfc082" strokeWidth="2" />
      </g>
      {[190, 408, 626, 844].map((y) => (
        <path
          key={y}
          d={`M374 ${y - 10}l10 10-10 10-10-10Z`}
          fill="#e7c580"
          stroke="#53442a"
          strokeWidth="3"
        />
      ))}
    </svg>
  );
});
