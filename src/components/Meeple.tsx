import type { Clan } from "../game/types.ts";

// Match the printed spaces on the domain board, garden and daimyo cards.
const silhouettes: Record<Clan, string> = {
  courtier: `M15 2q1-2 2 0l.5 1H19l-1 1q2 1 2 4
    Q34 8 29 12q5 4-5 5l3 4 1-2q3 1 1 3 3 1 0 4l1 4H19l-1-1.6h-4L13 30H2l1.6-6H2l6-7Q-2 16 3 12-2 8 12 8q0-3 2-4l-1-1h1.5Z`,
  gardener: `M14 2 4 8h6v1q-3 1-7 5-3 4 4 4h1Q4 24 3 30h9l1-2h5l1 2h10V16l1-1-1-2V8l3-6H22l4 6v4l-8-3V8h6Z
    M26 18v6l-4-6Z`,
  warrior: `M4 2Q1 5 3 17l3 1 2-1 1 2-6 5 2 1-1 5h10l2-4 2 4h11l-2-5 2-1-6-6
    L31 16 26 10 22 11 24 8 20 6 18 2 16 4 14 2 12 6 8 8 10 10 6 12Z`,
};

export function Meeple({
  player,
  kind = "courtier",
  size = 28,
}: {
  player: number;
  kind?: Clan;
  size?: number;
}) {
  const shape = silhouettes[kind];
  return (
    <svg
      className={`original-meeple p${player} role-${kind}`}
      width={size}
      height={size}
      viewBox="0 0 34 35"
      fillRule="evenodd"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform="translate(1 0)">
        <path
          d={shape}
          transform="translate(0 2)"
          fill="currentColor"
          stroke="#352619"
          strokeWidth="1.6"
        />
        <path
          d={shape}
          transform="translate(0 2)"
          fill="#251808"
          opacity=".42"
        />
        <path d={shape} fill="currentColor" stroke="#39251b" strokeWidth="2" />
        <path d={shape} fill="none" stroke="#fff1c8" strokeWidth=".85" />
      </g>
    </svg>
  );
}
