export function Meeple({
  player,
  kind = "courtier",
  size = 28,
}: {
  player: number;
  kind?: string;
  size?: number;
}) {
  const shapes = {
    courtier: "M14 1h6v7l7 4-4 6 5 13H4l5-13-4-6 9-4Z",
    gardener: "M16 2 2 12h8l-3 9-2 10h22l-2-10-3-9h8L16 2Z",
    warrior: "M3 2 12 7h8l9-5-4 11-4 3 7 15H4l7-15-4-3L3 2Z",
  };
  return (
    <svg
      className={`original-meeple p${player} role-${kind}`}
      width={size}
      height={size}
      viewBox="0 0 32 34"
      aria-hidden="true"
    >
      <path
        d={shapes[kind as keyof typeof shapes] ?? shapes.courtier}
        fill="currentColor"
        stroke="#392b25"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {kind === "gardener" ? (
        <g fill="none" stroke="#f8dfb0" strokeWidth="1.5">
          <path d="M4 12h24M12 7l-3 5m9-6 4 6M13 17h7v10h-7zM27 15v17M24 15h6" />
        </g>
      ) : kind === "warrior" ? (
        <g fill="none" stroke="#f8dfb0" strokeWidth="1.4">
          <path d="M11 10h10v6H11zM10 21h12M8 25h16M7 29h18M14 19v11M19 19v11" />
        </g>
      ) : (
        <g fill="none" stroke="#f8dfb0" strokeWidth="1.4">
          <path d="m10 13 7 8 6-8M17 21v10M10 26h13M15 3v5" />
        </g>
      )}
    </svg>
  );
}
