import { ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function Panel({ children, className = '', title }: { children: ReactNode; className?: string; title?: ReactNode }) {
  return (
    <section className={`panel ${className}`}>
      {title && <h2 className="panel-title">{title}</h2>}
      {children}
    </section>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(t => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === value}
          className={`tab${t.id === value ? ' active' : ''}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({ children, onClose, wide }: { children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true">
        <button className="modal-close icon-button" onClick={onClose} aria-label="Close">
          ✕
        </button>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Loading() {
  return (
    <div className="loading" aria-label="Loading">
      <span />
      <span />
      <span />
    </div>
  );
}

export function Empty({ children = 'No data available.' }: { children?: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function ErrorMessage({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  return <div className="error-message">{error.message}</div>;
}

export function Dropdown({
  button,
  children,
  align = 'left',
}: {
  button: (open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="dropdown" ref={ref}>
      <div onClick={() => setOpen(o => !o)}>{button(open)}</div>
      {open && <div className={`dropdown-menu ${align}`}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

export function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <input readOnly value={value} onFocus={e => e.target.select()} />
      <button
        className="icon-button"
        title="Copy"
        onClick={() => {
          navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? '✓' : '⧉'}
      </button>
    </div>
  );
}

/** Deterministic, privacy-friendly avatar derived from the session id. */
export function Avatar({ seed, size = 40 }: { seed: string; size?: number }) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const hue = Math.abs(h) % 360;
  const hue2 = (hue + 40 + (Math.abs(h >> 8) % 80)) % 360;
  const cells: boolean[] = [];
  for (let i = 0; i < 15; i++) cells.push(((h >> i) & 1) === 1);
  return (
    <svg className="avatar" width={size} height={size} viewBox="0 0 50 50" aria-hidden>
      <defs>
        <linearGradient id={`g${seed.slice(0, 8)}`} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor={`hsl(${hue} 70% 62%)`} />
          <stop offset="1" stopColor={`hsl(${hue2} 70% 48%)`} />
        </linearGradient>
      </defs>
      <circle cx="25" cy="25" r="25" fill={`url(#g${seed.slice(0, 8)})`} />
      {cells.map((on, i) => {
        if (!on) return null;
        const col = i % 3;
        const row = Math.floor(i / 3);
        const xs = col === 2 ? [2] : [col, 4 - col];
        return xs.map(x => (
          <rect key={`${i}-${x}`} x={10 + x * 6} y={10 + row * 6} width="6" height="6" fill="rgba(255,255,255,0.85)" rx="1" />
        ));
      })}
    </svg>
  );
}
