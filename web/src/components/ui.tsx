import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';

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
        <button className="modal-close icon-button" onClick={onClose} aria-label={t('Close')}>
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
    <div className="loading" aria-label={t('Loading')}>
      <span />
      <span />
      <span />
    </div>
  );
}

export function Empty({ children }: { children?: ReactNode }) {
  return <div className="empty">{children ?? t('No data available.')}</div>;
}

export function ErrorMessage({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  return <div className="error-message">{t(error.message)}</div>;
}

export function Dropdown({
  button,
  children,
  align = 'left',
  up,
}: {
  button: (open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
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

  // Keep open menus inside the viewport on narrow screens regardless of align.
  useLayoutEffect(() => {
    if (!open) return;
    const el = menuRef.current;
    if (!el) return;
    const clamp = () => {
      el.style.transform = '';
      const rect = el.getBoundingClientRect();
      const pad = 12;
      const vw = document.documentElement.clientWidth || window.innerWidth;
      let dx = 0;
      if (rect.right > vw - pad) dx = vw - pad - rect.right;
      if (rect.left + dx < pad) dx = pad - rect.left;
      el.style.transform = dx ? `translateX(${Math.round(dx)}px)` : '';
    };
    clamp();
    window.addEventListener('resize', clamp);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(clamp) : null;
    ro?.observe(el);
    return () => {
      window.removeEventListener('resize', clamp);
      ro?.disconnect();
    };
  }, [open, align, up]);

  return (
    <div className="dropdown" ref={ref}>
      <div onClick={() => setOpen(o => !o)}>{button(open)}</div>
      {open && (
        <div ref={menuRef} className={`dropdown-menu ${align}${up ? ' up' : ''}`}>
          {children(() => setOpen(false))}
        </div>
      )}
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
        title={t('Copy')}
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
  // Earthy palette that fits the rust theme: rust, copper, brass, oxide, patina, steel.
  const HUES = [14, 22, 30, 38, 46, 168, 178, 205];
  const hue = HUES[Math.abs(h) % HUES.length];
  const hue2 = hue + 8;
  const cells: boolean[] = [];
  for (let i = 0; i < 15; i++) cells.push(((h >> i) & 1) === 1);
  return (
    <svg className="avatar" width={size} height={size} viewBox="0 0 50 50" aria-hidden>
      <defs>
        <linearGradient id={`g${seed.slice(0, 8)}`} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor={`hsl(${hue} 52% 56%)`} />
          <stop offset="1" stopColor={`hsl(${hue2} 48% 34%)`} />
        </linearGradient>
      </defs>
      <circle cx="25" cy="25" r="25" fill={`url(#g${seed.slice(0, 8)})`} />
      {cells.map((on, i) => {
        if (!on) return null;
        const col = i % 3;
        const row = Math.floor(i / 3);
        const xs = col === 2 ? [2] : [col, 4 - col];
        return xs.map(x => (
          <rect key={`${i}-${x}`} x={10 + x * 6} y={10 + row * 6} width="6" height="6" fill="rgba(255,244,232,0.82)" rx="1" />
        ));
      })}
    </svg>
  );
}

/** Website favicon fetched and cached by the server; falls back to a stamped letter. */
export function Favicon({ websiteId, name, small }: { websiteId: string; name: string; small?: boolean }) {
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  const letter = (name.replace(/[^\p{L}\p{N}]/gu, '')[0] || '?').toUpperCase();
  return (
    <span className={`favicon${small ? ' small' : ''}`} aria-hidden>
      {state === 'failed' ? (
        <span className="favicon-letter">{letter}</span>
      ) : (
        <img
          src={`/api/websites/${websiteId}/favicon`}
          alt=""
          loading="lazy"
          style={state === 'loading' ? { opacity: 0 } : undefined}
          onLoad={() => setState('ok')}
          onError={() => setState('failed')}
        />
      )}
    </span>
  );
}
