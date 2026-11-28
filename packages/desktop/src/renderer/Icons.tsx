import { useId, type ReactNode } from "react";

/** Hypr Markets ring mark (same artwork as the site favicon). */
export function Logo({ size = 28, tile = true }: { size?: number; tile?: boolean }) {
  const id = `g${useId().replace(/:/g, "")}`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Hypr Markets" style={{ flex: "none", display: "block" }}>
      <defs>
        <linearGradient id={id} x1="3" y1="21" x2="21" y2="3" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8FB3D4" />
          <stop offset="1" stopColor="#9ABFBB" />
        </linearGradient>
      </defs>
      {tile && <rect width="24" height="24" rx="6" fill="#191C22" stroke="#30343C" strokeWidth="0.6" />}
      <path d="M18.13 17.14A8 8 0 1 1 18.93 8" fill="none" stroke={`url(#${id})`} strokeWidth="2.3" strokeLinecap="round" />
      <path d="M18.93 8A8 8 0 0 1 19.9 10.6" fill="none" stroke="#9ABFBB" strokeWidth="1.2" strokeLinecap="round" opacity=".55" />
      <circle cx="19.92" cy="13.1" r="1.85" fill="#E8EBF0" />
    </svg>
  );
}

const make =
  (children: ReactNode, fill = false) =>
  ({ className }: { className?: string }) => (
    <svg className={className} viewBox="0 0 24 24" fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );

export const I = {
  check: make(<path d="M20 6 9 17l-5-5" />),
  x: make(<path d="M18 6 6 18M6 6l12 12" />),
  chevron: make(<path d="m6 9 6 6 6-6" />),
  search: make(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  lock: make(<><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>),
  info: make(<><circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" /></>),
  alert: make(<><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></>),
  alertCircle: make(<><circle cx="12" cy="12" r="9" /><path d="M12 8v4M12 16h.01" /></>),
  external: make(<><path d="M15 3h6v6M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></>),
  play: make(<path d="M7 4.5v15l12-7.5-12-7.5Z" />, true),
  stop: make(<rect x="6" y="6" width="12" height="12" rx="2" />, true),
  plug: make(<><path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v5" /></>),
  apps: make(<><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>),
  help: make(<><circle cx="12" cy="12" r="9" /><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" /></>),
  shield: make(<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />),
  wallet: make(<><path d="M20 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15v4" /><path d="M3 5v14a2 2 0 0 0 2 2h15v-4" /><path d="M18 12a2 2 0 0 0 0 4h4v-4Z" /></>),
  flask: make(<><path d="M9 3h6M10 3v6L4.5 18.5A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.5L14 9V3" /><path d="M7 15h10" /></>),
  arrow: make(<path d="M5 12h14M13 6l6 6-6 6" />),
  eye: make(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>),
  eyeOff: make(<><path d="M9.9 4.2A9.8 9.8 0 0 1 12 4c6.5 0 10 8 10 8a17 17 0 0 1-2.2 3.2M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M2 2l20 20" /><path d="M14.1 14.1a3 3 0 0 1-4.2-4.2" /></>),
  plus: make(<path d="M12 5v14M5 12h14" />),
  trash: make(<><path d="M3 6h18M8 6V4h8v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14" /></>),
  code: make(<path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />),
  globe: make(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>),
  book: make(<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14Z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" /></>),
  pulse: make(<path d="M3 12h4l3-8 4 16 3-8h4" />),
  inbox: make(<><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.5 5h13l3.5 7v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6l3.5-7Z" /></>),
  refresh: make(<><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /></>),
  key: make(<><circle cx="7.5" cy="15.5" r="4.5" /><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14 9l2 2" /></>),
  link: make(<><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></>),
};

/** Small line icon for each app in the family. */
export function ToolGlyph({ id, className }: { id: string; className?: string }) {
  const p = { className, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (id) {
    case "grid-bot":
      return <svg {...p}><path d="M3 6h18M3 12h18M3 18h18" /><path d="m6 15 4-5 4 3 4-6" strokeWidth="1.6" /></svg>;
    case "copy-trader":
      return <svg {...p}><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M4 16V5a2 2 0 0 1 2-2h11" /></svg>;
    case "trading-bot":
      return <svg {...p}><path d="M3 3v18h18" /><path d="m7 15 4-4 3 3 6-7" /></svg>;
    case "martingale-bot":
      return <svg {...p}><path d="M4 20h4v-4h4v-4h4V8h4" /><path d="M4 4v4" /></svg>;
    case "basket-rebalancer":
      return <svg {...p}><path d="M21 12A9 9 0 1 1 12 3v9h9Z" /><path d="M15 3.5A9 9 0 0 1 20.5 9H15V3.5Z" /></svg>;
    case "funding-arb":
      return <svg {...p}><path d="M7 4 3 8l4 4" /><path d="M3 8h13" /><path d="m17 20 4-4-4-4" /><path d="M21 16H8" /></svg>;
    case "signal-follower":
      return <svg {...p}><path d="M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4" /><circle cx="12" cy="12" r="2" /></svg>;
    default:
      return <svg {...p}><circle cx="12" cy="12" r="9" /></svg>;
  }
}
