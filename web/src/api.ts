import { useCallback, useEffect, useRef, useState } from 'react';
import { handleDemoApi, isDemoRequest } from './demo';

const TOKEN_KEY = 'rt.token';
const USER_KEY = 'rt.user';

export type User = { id: string; username: string; role: string; isAdmin: boolean; createdAt: string };

// Public share links: a read-only token for one website, kept in memory only.
let shareToken: string | null = null;
export function setShareToken(token: string | null) {
  shareToken = token;
}
export function isShared() {
  return shareToken !== null;
}
/** Only admins change websites (settings, goals, monitoring, sharing); other users read. */
export function canEdit() {
  return !isShared() && !!getStoredUser()?.isAdmin;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuth(token: string | null, user?: User | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
    else if (!token) localStorage.removeItem(USER_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function getStoredUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Params = Record<string, string | number | boolean | undefined | null>;

export function buildQuery(params?: Params) {
  if (!params) return '';
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

export async function api<T = any>(method: string, path: string, body?: unknown, params?: Params): Promise<T> {
  if (method === 'GET' && isDemoRequest(path, shareToken)) {
    return handleDemoApi(path, params) as T;
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getToken();
  if (shareToken) headers['x-umami-share-token'] = shareToken;
  else if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api${path}${buildQuery(params)}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !shareToken && !path.startsWith('/auth/login')) {
    setAuth(null);
    if (!location.pathname.startsWith('/login')) location.href = '/login';
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiError(res.status, data?.error?.message || res.statusText);
  }
  return data as T;
}

export const get = <T = any>(path: string, params?: Params) => api<T>('GET', path, undefined, params);
export const post = <T = any>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const del = <T = any>(path: string) => api<T>('DELETE', path);

/** Fetches `path` with `params`; refetches when they change or every `refreshMs`. */
export function useApi<T = any>(path: string | null, params?: Params, refreshMs?: number) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(false);
  const key = path ? `${path}${buildQuery(params)}` : null;
  const seq = useRef(0);

  const load = useCallback(
    async (silent = false) => {
      if (!path) return;
      const id = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const result = await get<T>(path, params);
        if (id === seq.current) {
          setData(result);
          setError(null);
        }
      } catch (e) {
        if (id === seq.current) setError(e as Error);
      } finally {
        if (id === seq.current) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  useEffect(() => {
    load();
    if (refreshMs) {
      const t = setInterval(() => load(true), refreshMs);
      return () => clearInterval(t);
    }
  }, [load, refreshMs]);

  return { data, error, loading, reload: load };
}

export type Branding = { name: string | null; logo: string | null; hasIcon?: boolean; hideOnShared?: boolean };

/**
 * Square 512 px PNG for the installed app, made from the brand logo. A logo on its own opaque
 * tile (checked at the middle of each edge, so rounded corners do not matter) gets that tile
 * colour as background and stays large. Other logos sit on the app background, inside the middle 60 % so
 * Android's round or rounded icon masks never cut them off.
 */
export async function makeAppIcon(logo: string): Promise<string> {
  const img = new Image();
  img.src = logo;
  await img.decode();
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  const probe = document.createElement('canvas');
  probe.width = probe.height = 64;
  const pg = probe.getContext('2d', { willReadFrequently: true })!;
  pg.drawImage(img, 0, 0, 64, 64);
  const edges = [
    [32, 1],
    [32, 62],
    [1, 32],
    [62, 32],
  ].map(([x, y]) => pg.getImageData(x, y, 1, 1).data);
  const tile = edges.every(d => d[3] > 200);
  const [r, gr, b] = edges[0];
  g.fillStyle = tile ? `rgb(${r}, ${gr}, ${b})` : '#120f0d';
  g.fillRect(0, 0, size, size);
  const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
  const box = tile ? size * 0.85 : size * 0.6;
  const w = ratio >= 1 ? box : box * ratio;
  const h = ratio >= 1 ? box / ratio : box;
  g.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
  return canvas.toDataURL('image/png');
}
let brandingCache: Promise<Branding> | null = null;
const brandingListeners = new Set<(b: Branding) => void>();

/** White-label name and logo (public). */
export function useBranding(): Branding | null {
  const [b, setB] = useState<Branding | null>(null);
  useEffect(() => {
    if (!brandingCache) brandingCache = get<Branding>('/branding').catch(() => ({ name: null, logo: null }));
    let live = true;
    brandingCache.then(v => live && setB(v));
    brandingListeners.add(setB);
    return () => {
      live = false;
      brandingListeners.delete(setB);
    };
  }, []);
  return b;
}

export function refreshBranding() {
  brandingCache = get<Branding>('/branding').catch(() => ({ name: null, logo: null }));
  brandingCache.then(v => brandingListeners.forEach(l => l(v)));
}
