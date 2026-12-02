import { useEffect } from 'react';
import { useBranding } from '../api';
import { Logo } from './Logo';

/** App name and logo, replaced by the white-label settings when set. */
export function Brand({ size = 28, large }: { size?: number; large?: boolean }) {
  const b = useBranding();
  useEffect(() => {
    if (b) document.title = b.name || 'rustytracking';
  }, [b]);
  if (!b) return <span className="brand-placeholder" style={{ height: size }} />;
  const logo = b.logo ? (
    <img className="brand-logo" src={b.logo} alt="" style={{ height: size, maxWidth: size * 5 }} />
  ) : (
    <Logo size={size} />
  );
  const name = b.name ? (
    <span className="brand-name">{b.name}</span>
  ) : b.logo ? null : (
    <span>
      <b>rusty</b>tracking
    </span>
  );
  return large ? (
    <>
      {logo}
      {name && <h1>{name}</h1>}
    </>
  ) : (
    <>
      {logo}
      {name}
    </>
  );
}
