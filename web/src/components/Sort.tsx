import { ReactNode, useState } from 'react';

export type SortState<K extends string> = { key: K; dir: 'asc' | 'desc' };

/** Column sorting that is remembered per browser (`storageKey`). */
export function useSort<K extends string>(storageKey: string, initial: SortState<K>, valid: readonly K[]) {
  const [sort, setSort] = useState<SortState<K>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (saved && valid.includes(saved.key) && (saved.dir === 'asc' || saved.dir === 'desc')) return saved;
    } catch {
      /* storage unavailable */
    }
    return initial;
  });
  /** First click sorts by the column (text ascending, numbers descending); a second click flips it. */
  const toggle = (key: K, firstDir: 'asc' | 'desc') => {
    const next: SortState<K> = sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: firstDir };
    setSort(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  return { sort, toggle };
}

/** Compares two values for sorting; missing values always go last. */
export function compareBy<T>(a: T | null | undefined, b: T | null | undefined, dir: 'asc' | 'desc'): number {
  const am = a === null || a === undefined;
  const bm = b === null || b === undefined;
  if (am || bm) return am && bm ? 0 : am ? 1 : -1;
  const c = typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b, undefined, { sensitivity: 'base' }) : a < b ? -1 : a > b ? 1 : 0;
  return dir === 'asc' ? c : -c;
}

export function SortHeader<K extends string>({
  label,
  k,
  sort,
  onSort,
  numeric,
  className,
}: {
  label: ReactNode;
  k: K;
  sort: SortState<K>;
  onSort: (key: K, firstDir: 'asc' | 'desc') => void;
  numeric?: boolean;
  className?: string;
}) {
  const active = sort.key === k;
  return (
    <button
      type="button"
      className={`sort-head${active ? ' active' : ''}${className ? ` ${className}` : ''}`}
      onClick={e => {
        e.preventDefault();
        onSort(k, numeric ? 'desc' : 'asc');
      }}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      {label}
      <span className="sort-arrow">{active ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
    </button>
  );
}
