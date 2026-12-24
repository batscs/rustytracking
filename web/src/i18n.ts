/**
 * Translations. English text is the key: `t('Visitors')` returns the German text when the
 * language is German and the text itself otherwise. Dictionaries live in `i18n/de/*.ts`
 * (one per area of the app, each `export default { 'English': 'Deutsch' }`).
 *
 * Placeholders: `t('{n} visits', { n: 5 })`.
 *
 * The language is read once at startup; switching reloads the page, so every component
 * renders with the new language without needing a context. Printed reports can have their own
 * language, see `withLang`.
 */

export type Lang = 'en' | 'de';
export const LANGS: [Lang, string][] = [
  ['en', 'English'],
  ['de', 'Deutsch'],
];

const modules = import.meta.glob<{ default: Record<string, string> }>('./i18n/de/*.ts', { eager: true });
const DE: Record<string, string> = Object.assign({}, ...Object.values(modules).map(m => m.default));

/** Public dashboards keep their own preferences, apart from the logged-in app. */
export function isSharePath(path = location.pathname) {
  return path.startsWith('/dashboard/') || path.startsWith('/share/');
}
const prefix = () => (isSharePath() ? 'rt.share' : 'rt');

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function browserLang(): Lang {
  return (navigator.languages?.[0] ?? navigator.language ?? '').toLowerCase().startsWith('de') ? 'de' : 'en';
}

function initialLang(): Lang {
  const s = stored(`${prefix()}.lang`);
  return s === 'de' || s === 'en' ? s : browserLang();
}

let lang: Lang = initialLang();
document.documentElement.lang = lang;

export function getLang(): Lang {
  return lang;
}

/** Renders with another language, e.g. a report for a client. `render` must be synchronous. */
export function withLang<T>(other: Lang, render: () => T): T {
  const own = lang;
  lang = other;
  try {
    return render();
  } finally {
    lang = own;
  }
}

/** BCP 47 locale for dates and numbers. */
export function locale(): string {
  return lang === 'de' ? 'de-DE' : 'en-US';
}

export function t(text: string, vars?: Record<string, string | number>): string {
  let out = lang === 'de' ? (DE[text] ?? text) : text;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
}

/** The visitor picked a language: remember it and re-render everything. */
export function setLang(next: Lang) {
  try {
    localStorage.setItem(`${prefix()}.lang`, next);
  } catch {
    /* storage unavailable */
  }
  if (next !== lang) location.reload();
}

/** Has the visitor picked a language/theme themselves (then a dashboard default does not apply)? */
export function hasOwnLang() {
  const s = stored(`${prefix()}.lang`);
  return s === 'de' || s === 'en';
}

/** Applies a dashboard's default language before it renders (no reload, nothing stored). */
export function applyDefaultLang(l: string | null | undefined) {
  if ((l === 'de' || l === 'en') && !hasOwnLang() && l !== lang) {
    lang = l;
    document.documentElement.lang = l;
  }
}

// ---------------------------------------------------------------------------
// Theme (dark is the default; the light theme is opt-in)
// ---------------------------------------------------------------------------

export type Theme = 'dark' | 'light';

export function getTheme(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function applyTheme(theme: Theme) {
  if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
  window.dispatchEvent(new Event('rt-theme'));
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(`${prefix()}.theme`, theme);
  } catch {
    /* storage unavailable */
  }
  applyTheme(theme);
}

export function applyDefaultTheme(theme: string | null | undefined) {
  const own = stored(`${prefix()}.theme`);
  if (own === 'light' || own === 'dark') return;
  applyTheme(theme === 'light' ? 'light' : 'dark');
}
