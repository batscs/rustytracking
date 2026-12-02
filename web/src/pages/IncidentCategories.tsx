import { useEffect, useState } from 'react';
import { del, post, useApi } from '../api';
import { ErrorMessage, Loading } from '../components/ui';
import { t } from '../i18n';
import type { Category } from './Incidents';

const PRESETS = ['#3c7f71', '#4f7cac', '#c2553d', '#c08a2e', '#8a8f98', '#7d5ba6', '#4c9a5b', '#b0567c'];

function CategoryRow({ c, onChange }: { c: Category; onChange: () => void }) {
  // Default names are stored in English and shown translated; editing keeps what you type.
  const [name, setName] = useState(t(c.name));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setName(t(c.name)), [c.name]);

  const save = async (body: Record<string, unknown>) => {
    setErr(null);
    try {
      await post(`/incident-categories/${c.id}`, body);
      onChange();
    } catch (e) {
      setErr(t((e as Error).message));
    }
  };
  const remove = async () => {
    const msg =
      c.incidents > 0
        ? t('Delete “{name}”? {n} incidents become uncategorized.', { name: t(c.name), n: c.incidents })
        : t('Delete “{name}”?', { name: t(c.name) });
    if (!confirm(msg)) return;
    await del(`/incident-categories/${c.id}`);
    onChange();
  };

  return (
    <div className="category-row">
      <input
        type="color"
        value={c.color}
        onChange={e => save({ color: e.target.value })}
        title={t('Color')}
        aria-label={t('Color')}
      />
      <input
        className="category-name"
        value={name}
        maxLength={60}
        onChange={e => setName(e.target.value)}
        onBlur={() => name.trim() && name !== t(c.name) && save({ name: name.trim() })}
        onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <label className="check" title={t('Expected incidents (maintenance, updates, false alarms) are not counted as unplanned downtime.')}>
        <input type="checkbox" checked={c.planned} onChange={e => save({ planned: e.target.checked })} /> {t('Expected')}
      </label>
      <span className="muted small nowrap">{c.incidents === 1 ? t('1 incident') : t('{n} incidents', { n: c.incidents })}</span>
      <button className="button small" onClick={remove}>
        {t('Delete')}
      </button>
      {err && <div className="error-message">{err}</div>}
    </div>
  );
}

export function IncidentCategorySettings() {
  const { data, error, reload } = useApi<Category[]>('/incident-categories');
  const [name, setName] = useState('');
  const [color, setColor] = useState(PRESETS[5]);
  const [planned, setPlanned] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const add = async () => {
    setErr(null);
    try {
      await post('/incident-categories', { name: name.trim(), color, planned });
      setName('');
      setPlanned(false);
      reload();
    } catch (e) {
      setErr(t((e as Error).message));
    }
  };

  return (
    <div className="form">
      <h2>{t('Incident categories')}</h2>
      <p className="muted">
        {t(
          'Categories sort incidents on the incidents page, e.g. planned maintenance or a technical fault. Incidents in an “expected” category are listed but not counted as unplanned downtime. Public dashboards show the category, never the note.',
        )}
      </p>
      <ErrorMessage error={error} />
      {!data ? (
        <Loading />
      ) : (
        <div className="category-list">
          {data.map(c => (
            <CategoryRow key={c.id} c={c} onChange={reload} />
          ))}
        </div>
      )}
      <h3>{t('New category')}</h3>
      <form
        className="category-row new"
        onSubmit={e => {
          e.preventDefault();
          if (name.trim()) add();
        }}
      >
        <input type="color" value={color} onChange={e => setColor(e.target.value)} aria-label={t('Color')} />
        <input className="category-name" value={name} maxLength={60} placeholder={t('e.g. DNS change')} onChange={e => setName(e.target.value)} />
        <label className="check">
          <input type="checkbox" checked={planned} onChange={e => setPlanned(e.target.checked)} /> {t('Expected')}
        </label>
        <button className="button primary small" type="submit" disabled={!name.trim()}>
          {t('Add')}
        </button>
      </form>
      {err && <div className="error-message">{err}</div>}
    </div>
  );
}
