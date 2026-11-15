import originalIcons from "../game/original-icons.json";
import { art } from "../game/art.ts";
import type { Color, Effect } from "../game/types.ts";
import { describe, isDark } from "../game/data.ts";
// The local sprite is a contiguous strip. Exact frame coordinates avoid the
// drift in the source website's percentage positions and preserve non-square icons.
const iconFrames: Record<string, { x: number; width: number; height: number }> =
  {};
let iconStripWidth = 0;
for (const [kind, icon] of Object.entries(originalIcons)) {
  const [width, height] = icon.aspect.split("/").map(Number);
  iconFrames[kind] = { x: iconStripWidth, width, height };
  iconStripWidth += width;
}
export function Glyph({ kind, size = 20 }: { kind: string; size?: number }) {
  const key =
    kind === "point" ? "points" : kind === "castle" ? "light-action" : kind;
  const icon = iconFrames[key];
  if (icon) {
    const ratio = icon.width / icon.height;
    return (
      <svg
        className="original-glyph"
        width={size * ratio}
        height={size}
        viewBox={`0 0 ${icon.width} ${icon.height}`}
        preserveAspectRatio="xMidYMid meet"
        overflow="hidden"
        aria-hidden="true"
        style={{ height: size, width: size * ratio, aspectRatio: ratio }}
      >
        <image
          href={art("icons")}
          x={-icon.x}
          y="0"
          width={iconStripWidth}
          height={icon.height}
        />
      </svg>
    );
  }
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
  if (kind === "coin")
    return (
      <svg {...props}>
        <circle cx="16" cy="16" r="12" />
        <circle cx="16" cy="16" r="9" strokeWidth=".6" />
        <path d="M13 13h6v6h-6z" />
      </svg>
    );
  if (kind === "seal")
    return (
      <svg {...props}>
        <path d="M16 3c4-4 7 3 5 6 6-2 10 4 5 7 5 4 1 10-5 8 2 6-5 10-8 5-4 4-9 0-7-5-6 0-8-7-3-10-4-5 2-10 7-7 0-5 5-6 6-4Z" />
        <circle cx="16" cy="16" r="4" />
        <path d="m16 8 0 4m8 4h-4m-4 8v-4M8 16h4" />
      </svg>
    );
  if (kind === "food")
    return (
      <svg {...props}>
        <path d="M5 15h22l-4 11H9L5 15Zm-1-1h24M8 11c0-7 16-7 16 0M10 9l1 2m4-4v3m5-1-1 2" />
      </svg>
    );
  if (kind === "iron")
    return (
      <svg {...props}>
        <path d="M5 8h22v5H5zM9 13c5 5 5 6 3 10H8v4h16v-4h-4c-2-4-2-5 3-10M4 8V5h24v3" />
      </svg>
    );
  if (kind === "pearl")
    return (
      <svg {...props}>
        <path d="M16 27C6 24 2 18 4 10 11 2 21 2 28 10c2 8-2 14-12 17Z" />
        <path d="M16 24 7 10m9 14L12 7m4 17 4-17m-4 17 9-14M4 17h24" />
        <circle cx="16" cy="23" r="3" fill="var(--paper)" />
      </svg>
    );
  if (kind === "lantern")
    return (
      <svg {...props}>
        <path d="M10 9h12v16H10zM7 9l9-6 9 6M8 25h16M13 29h6M13 14h6v7h-6zM16 3V1" />
      </svg>
    );
  if (kind === "courtier")
    return (
      <svg {...props}>
        <path d="M14 8V3h5v5M11 9h11l4 18H6l5-18Z" />
        <path d="m11 10 5 7 6-7M16 17v11M10 26l6-9 6 9" />
      </svg>
    );
  if (kind === "warrior")
    return (
      <svg {...props}>
        <path d="m6 10 4 4h12l4-4M10 13l2-8h8l2 8M11 17h10l5 11H6l5-11Zm5 1v9M12 21h8M4 4l5 5M28 4l-5 5" />
      </svg>
    );
  if (kind === "gardener")
    return (
      <svg {...props}>
        <path d="M6 10q10-14 20 0H6Zm7 3h6l5 15H8l5-15Zm3 1v14M5 3v24M2 26h6M24 16l5-6" />
      </svg>
    );
  if (kind === "well")
    return (
      <svg {...props}>
        <path d="M5 14h22v13H5zM3 13l13-9 13 9M16 3v8M9 17h14M9 21h14M11 14v13M21 14v13" />
      </svg>
    );
  if (kind === "point")
    return (
      <svg {...props}>
        <path d="M3 10q13-12 26 0L18 27h-4L3 10Z" />
        <path d="m8 8 7 16M16 5v19M24 8l-7 16M13 27h6" />
      </svg>
    );
  if (kind === "influence")
    return (
      <svg {...props}>
        <path d="M4 21q8-10 16-10l6-4-3 7-5 1-6 10M14 15l-7-9q11 0 13 5M18 16l6 4-8-1M12 25v4m-3-4v4" />
      </svg>
    );
  if (kind === "resource")
    return (
      <svg {...props}>
        <circle cx="16" cy="8" r="5" />
        <circle cx="8" cy="22" r="5" />
        <circle cx="24" cy="22" r="5" />
        <path d="m13 13-3 4m8-4 4 4m-8 5h4" />
      </svg>
    );
  return (
    <svg {...props}>
      <path d="M4 26h24M8 24V12h16v12M3 12l13-8 13 8M10 4l6-3 6 3M13 15h6v9M10 10V6h12v4" />
    </svg>
  );
}
export function DieFace({
  value,
  color = "white",
  size = 34,
}: {
  value: number;
  color?: Color;
  size?: number;
}) {
  const points: Record<number, number[][]> = {
    1: [[16, 16]],
    2: [
      [9, 9],
      [23, 23],
    ],
    3: [
      [9, 9],
      [16, 16],
      [23, 23],
    ],
    4: [
      [9, 9],
      [23, 9],
      [9, 23],
      [23, 23],
    ],
    5: [
      [9, 9],
      [23, 9],
      [16, 16],
      [9, 23],
      [23, 23],
    ],
    6: [
      [9, 8],
      [23, 8],
      [9, 16],
      [23, 16],
      [9, 24],
      [23, 24],
    ],
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={`die-face ${color}`}
      aria-hidden="true"
    >
      <rect x="1" y="1" width="30" height="30" rx="5" fill="currentColor" />
      <path d="M5 3h22" stroke="white" opacity=".35" />
      {(points[value] ?? []).map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="2.1" className="pip" />
      ))}
    </svg>
  );
}
export function EffectLine({
  effect,
  compact = false,
}: {
  effect: Effect;
  compact?: boolean;
}) {
  if (effect.kind === "group")
    return (
      <span className="effect-line">
        {effect.effects.map((e, i) => (
          <span className="effect-part" key={i}>
            {i > 0 && <i>＋</i>}
            <EffectLine effect={e} compact={compact} />
          </span>
        ))}
      </span>
    );
  if (effect.kind === "pay")
    return (
      <span className="effect-line">
        <span className="pay-cost">
          {effect.n}
          <Glyph kind={effect.resource} size={16} />
        </span>
        <i>→</i>
        <EffectLine effect={effect.effect} compact={compact} />
      </span>
    );
  if (effect.kind === "choice")
    return (
      <span className="effect-line">
        {effect.effects.map((e, i) => (
          <span className="effect-part" key={i}>
            {i > 0 && <i>/</i>}
            <EffectLine effect={e} compact={compact} />
          </span>
        ))}
      </span>
    );
  const label = describe(effect);
  return (
    <span
      className={`effect-line e-${effect.kind === "gain" ? effect.resource : effect.kind} ${isDark(effect) ? "clan-effect" : ""}`}
      title={label}
    >
      {"n" in effect && <b>{effect.n}</b>}
      <Glyph
        kind={
          effect.kind === "gain"
            ? effect.resource
            : effect.kind === "castle"
              ? effect.light
                ? "light-action"
                : effect.color
                  ? `${effect.color}-die`
                  : "any-die"
              : effect.kind
        }
        size={compact ? 18 : 21}
      />
      {!compact && (
        <span>
          {effect.kind === "gain"
            ? {
                food: "粮食",
                iron: "铁",
                pearl: "珍珠母",
                coin: "钱币",
                seal: "印章",
                point: "家族分",
              }[effect.resource]
            : effect.kind === "resource"
              ? "自选资源"
              : effect.kind === "influence"
                ? "影响力"
                : effect.kind === "castle"
                  ? effect.light
                    ? "浅色行动"
                    : effect.color
                      ? `${{ coral: "珊瑚", black: "墨黑", white: "象牙" }[effect.color]}骰标`
                      : "骰标行动"
                  : label.replace("行动", "")}
        </span>
      )}
    </span>
  );
}
export function CastleArt({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 800 620"
      className={`castle-art ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="hill" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#a9b8a5" />
          <stop offset="1" stopColor="#d1d4bd" />
        </linearGradient>
        <pattern
          id="stone"
          width="32"
          height="20"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M0 0h32v20H0zM16 0v20"
            fill="none"
            stroke="#728e82"
            strokeWidth="1"
            opacity=".5"
          />
        </pattern>
      </defs>
      <circle cx="586" cy="158" r="107" fill="#db9985" opacity=".4" />
      <path d="M0 454Q130 350 287 410T568 370T800 400V620H0Z" fill="#d9d9bf" />
      <path d="M83 555 214 377l353-9 165 187Z" fill="url(#hill)" />
      <path d="m200 524 34-119h348l41 119Z" fill="#a4b3a0" />
      <path d="m200 524 34-119h348l41 119Z" fill="url(#stone)" />
      <path d="M238 327h331v95H238z" fill="#f6f2df" stroke="#7c8e7f" />
      <path d="M285 240h240v105H285z" fill="#fff9e8" stroke="#7c8e7f" />
      <path d="M326 167h160v91H326z" fill="#f6f2df" stroke="#7c8e7f" />
      <path d="M353 108h105v76H353z" fill="#fff9e8" stroke="#7c8e7f" />
      {[
        [405, 108, 94],
        [406, 170, 143],
        [405, 248, 202],
        [403, 338, 269],
      ].map(([x, y, w], i) => (
        <g key={i}>
          <path
            d={`M${x - w / 2} ${y - 8}q${w / 2} -45 ${w} 0l40 12q-20 13 -48 10H${x - w / 2 + 5}q-23 2 -44-10Z`}
            fill="#31544d"
          />
          <path
            d={`M${x - w / 2 - 27} ${y + 14}q${w / 2 + 27} -11 ${w + 54} 0`}
            fill="none"
            stroke="#b6bda4"
            strokeWidth="2"
          />
          <path
            d={`M${x - 14} ${y + 9}l14-19 16 19`}
            fill="#f8f3df"
            stroke="#7d9184"
          />
        </g>
      ))}
      {[
        [374, 132],
        [413, 132],
        [348, 200],
        [386, 200],
        [425, 200],
        [464, 200],
        [310, 279],
        [351, 279],
        [392, 279],
        [433, 279],
        [474, 279],
        [266, 365],
        [307, 365],
        [348, 365],
        [389, 365],
        [430, 365],
        [471, 365],
        [512, 365],
      ].map(([x, y], i) => (
        <g key={i}>
          <path d={`M${x} ${y}h15v23h-15z`} fill="#244b45" />
          {[4, 8, 12].map((n) => (
            <path
              key={n}
              d={`M${x + n} ${y}v23`}
              stroke="#a3af96"
              strokeWidth="1"
            />
          ))}
        </g>
      ))}
      <path d="M384 376h39v46h-39z" fill="#4d6251" />
      <path
        d="M232 421h354M292 340h229M334 257h147M360 184h95"
        stroke="#9ba88e"
        strokeWidth="4"
      />
      <g fill="#6e8a74">
        <path d="m106 520 7-139 9 139" />
        <path d="M114 380q-41 5-48 41 39 12 72-6 44 8 57-10-27-30-81-25ZM105 416q-43-4-60 24 27 17 63 4 51 11 83-10-27-27-86-18Z" />
        <path d="m662 525 8-109 8 109" />
        <path d="M672 414q-49-8-66 25 30 14 61 1 37 17 72-6-25-30-67-20Z" />
      </g>
      <path
        d="M92 551q170-23 279 6t367-5M60 574q238-16 365 6t333-6"
        fill="none"
        stroke="#829e91"
        strokeWidth="2"
        opacity=".5"
      />
      <g stroke="#637e73" strokeWidth="2" fill="none">
        <path d="m183 154 10-4 13 7m-8-32 8-3 11 5m399 153 11-5 14 7m-17-27 7-3 10 5" />
      </g>
      <g fill="#dca894" opacity=".7">
        <circle cx="707" cy="478" r="22" />
        <circle cx="728" cy="490" r="26" />
        <circle cx="690" cy="495" r="25" />
        <circle cx="117" cy="504" r="21" />
        <circle cx="141" cy="502" r="19" />
      </g>
    </svg>
  );
}
export function Crest({
  red = false,
  size = 40,
}: {
  red?: boolean;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 50 50"
      aria-hidden="true"
      className={red ? "crest red" : "crest"}
    >
      <circle cx="25" cy="25" r="23" fill="none" stroke="currentColor" />
      <circle
        cx="25"
        cy="25"
        r="19"
        fill="none"
        stroke="currentColor"
        strokeWidth=".6"
      />
      {[0, 72, 144, 216, 288].map((deg) => (
        <ellipse
          key={deg}
          cx="25"
          cy="16"
          rx="5.8"
          ry="9.5"
          fill="none"
          stroke="currentColor"
          transform={`rotate(${deg} 25 25)`}
        />
      ))}
      <circle cx="25" cy="25" r="3" fill="currentColor" />
    </svg>
  );
}
