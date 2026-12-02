import { useId } from 'react';

/** Rusted cog with a tracking line: rust (metal) + tracking. */
export const GEAR_PATH =
  'M27.27 8.98 L28.97 3.16 L35.03 3.16 L36.73 8.98 L43.18 11.33 L48.22 7.96 L52.86 11.85 L50.42 17.40 L53.85 23.35 L59.88 24.01 L60.93 29.98 L55.49 32.66 L54.30 39.42 L58.49 43.80 L55.46 49.05 L49.57 47.60 L44.31 52.02 L44.71 58.07 L39.02 60.14 L35.43 55.25 L28.57 55.25 L24.98 60.14 L19.29 58.07 L19.69 52.02 L14.43 47.60 L8.54 49.05 L5.51 43.80 L9.70 39.42 L8.51 32.66 L3.07 29.98 L4.12 24.01 L10.15 23.35 L13.58 17.40 L11.14 11.85 L15.78 7.96 L20.82 11.33 Z';

const BOLTS = [45, 135, 225, 315].map(a => {
  const r = (a * Math.PI) / 180;
  return { x: 32 + 19.2 * Math.cos(r), y: 32 + 19.2 * Math.sin(r) };
});

export function Logo({ size = 28, title }: { size?: number; title?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className="logo" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={`rust${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f2955a" />
          <stop offset="0.45" stopColor="#c9581f" />
          <stop offset="1" stopColor="#7a2c0f" />
        </linearGradient>
        <filter id={`grain${id}`} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" />
          <feColorMatrix values="0 0 0 0 0.33  0 0 0 0 0.11  0 0 0 0 0.03  0 0 0 1.7 -0.8" />
          <feComposite in2="SourceGraphic" operator="in" />
        </filter>
        <clipPath id={`clip${id}`}>
          <path d={GEAR_PATH} />
        </clipPath>
      </defs>
      <path d={GEAR_PATH} fill={`url(#rust${id})`} />
      <path d={GEAR_PATH} fill="#000" filter={`url(#grain${id})`} opacity="0.55" />
      <g clipPath={`url(#clip${id})`}>
        <g fill="#4a1907" opacity="0.42">
          <ellipse cx="13" cy="21" rx="4.2" ry="2.3" transform="rotate(-35 13 21)" />
          <ellipse cx="51" cy="44" rx="5" ry="2.1" transform="rotate(32 51 44)" />
          <ellipse cx="25" cy="54" rx="3.2" ry="1.6" transform="rotate(-10 25 54)" />
          <ellipse cx="46" cy="11" rx="2.6" ry="1.4" transform="rotate(25 46 11)" />
        </g>
        <g fill="#f7ae7c" opacity="0.5">
          <circle cx="18" cy="12" r="0.9" />
          <circle cx="56" cy="28" r="0.7" />
          <circle cx="9" cy="37" r="0.8" />
          <circle cx="40" cy="57" r="0.7" />
        </g>
      </g>
      <path d={GEAR_PATH} fill="none" stroke="rgba(255,214,180,0.35)" strokeWidth="0.8" />
      {BOLTS.map((b, i) => (
        <g key={i}>
          <circle cx={b.x} cy={b.y} r="1.9" fill="#5a2210" />
          <circle cx={b.x - 0.5} cy={b.y - 0.5} r="0.8" fill="rgba(255,210,170,0.55)" />
        </g>
      ))}
      <circle cx="32" cy="32" r="14.6" fill="#17110e" />
      <circle cx="32" cy="32" r="14.6" fill="none" stroke="rgba(0,0,0,0.5)" strokeWidth="1.6" />
      <circle cx="32" cy="32" r="13.4" fill="none" stroke="rgba(255,214,180,0.12)" strokeWidth="0.8" />
      <polyline
        points="22.5,39.5 28.5,33 33,36.5 41,26.5"
        fill="none"
        stroke="#ffd2a8"
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="41" cy="26.5" r="5.4" fill="none" stroke="#f2955a" strokeWidth="1.2" opacity="0.55" />
      <circle cx="41" cy="26.5" r="2.9" fill="#fff0e2" />
    </svg>
  );
}
