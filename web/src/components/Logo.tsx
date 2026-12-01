export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="logo">
      <circle cx="16" cy="16" r="15" fill="currentColor" />
      <path d="M8 21c2.5-6 5-9 8-9s5.5 3 8 9" stroke="var(--logo-fg, #fff)" strokeWidth="3" fill="none" strokeLinecap="round" />
      <circle cx="16" cy="11" r="2.6" fill="var(--logo-fg, #fff)" />
    </svg>
  );
}
