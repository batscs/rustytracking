import { useState } from 'react';
import { Sankey, SankeyLink, SankeyNode } from '../components/Sankey';
import { useParams } from 'react-router-dom';
import { useApi } from '../api';
import { Dropdown, Empty, Loading } from '../components/ui';
import { formatLongNumber } from '../format';
import { useDashboard } from '../hooks';
import { t } from '../i18n';

type JourneyData = {
  visits: number;
  shown: number;
  steps: number;
  anchor: 'start' | 'end';
  nodes: SankeyNode[];
  links: SankeyLink[];
};

/** Sentinel for visits without an external referrer. */
const DIRECT = 'direct';
/** Entry page shown by default; "" means every entry page. */
const DEFAULT_ENTRY = '/';

function SourcePicker({ options, value, onChange }: { options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const label = (s: string) => (s === DIRECT ? t('Direct') : s);
  const toggle = (s: string) => onChange(value.includes(s) ? value.filter(v => v !== s) : [...value, s]);
  const all = [DIRECT, ...options.filter(o => o !== DIRECT)];
  for (const v of value) if (!all.includes(v)) all.push(v);
  return (
    <Dropdown
      button={() => (
        <button className="button journey-source-button">
          <span className="journey-source-label">
            {value.length === 0 ? t('All sources') : value.length === 1 ? label(value[0]) : t('{n} sources', { n: value.length })}
          </span>{' '}
          <span className="caret">▾</span>
        </button>
      )}
    >
      {() => (
        <ul className="menu scroll journey-source-menu">
          <li>
            <button className={value.length === 0 ? 'selected' : ''} onClick={() => onChange([])}>
              {t('All sources')}
            </button>
          </li>
          {all.map((s, i) => (
            <li key={s} className={i === 0 ? 'divider-before' : ''}>
              <label className="journey-source-option">
                <input type="checkbox" checked={value.includes(s)} onChange={() => toggle(s)} />
                <span>{label(s)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Dropdown>
  );
}

export function Journeys() {
  const { websiteId = '' } = useParams();
  const { query } = useDashboard(websiteId);
  const [steps, setSteps] = useState(5);
  const [kind, setKind] = useState<'e' | 'p'>('e');
  const [value, setValue] = useState('');
  const [mode, setMode] = useState<'all' | 'end' | 'start'>('all');
  const anchor = mode === 'start' ? 'start' : 'end';
  const [through, setThrough] = useState<string>('');
  const [sources, setSources] = useState<string[]>([]);
  const [entryPage, setEntryPage] = useState(DEFAULT_ENTRY);
  const contains = mode !== 'all' && value.trim() ? `${kind}:${value.trim()}` : '';

  const { data, loading } = useApi<JourneyData>(`/websites/${websiteId}/journeys`, {
    ...query,
    steps,
    contains,
    anchor: contains ? anchor : undefined,
    through: through || undefined,
    sources: sources.length ? sources.join(',') : undefined,
    entryPage: entryPage || undefined,
  });
  const { data: referrers } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...query, type: 'referrer', limit: 50 });
  const { data: entries } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...query, type: 'entry', limit: 50 });
  const entryOptions = (entries ?? []).map(e => e.x).filter(Boolean);
  if (entryPage && !entryOptions.includes(entryPage)) entryOptions.unshift(entryPage);
  const { data: events } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...query, type: 'event', limit: 50 });
  const { data: pages } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...query, type: 'path', limit: 50 });

  return (
    <div className="page">
      <section className="panel journey-controls">
        <div className="journey-query">
          <span>{t('Show')}</span>
          <select value={steps} onChange={e => setSteps(Number(e.target.value))}>
            {[3, 4, 5, 6, 7, 8].map(n => (
              <option key={n} value={n}>
                {t('{n} steps', { n })}
              </option>
            ))}
          </select>
          <span>{t('of visits')}</span>
          <select
            value={mode}
            onChange={e => {
              setMode(e.target.value as 'all' | 'end' | 'start');
              setThrough('');
            }}
          >
            <option value="all">{t('from the start')}</option>
            <option value="end">{t('leading to')}</option>
            <option value="start">{t('after')}</option>
          </select>
          {mode !== 'all' && (
            <>
              <select
                value={kind}
                onChange={e => {
                  setKind(e.target.value as 'e' | 'p');
                  setValue('');
                  setThrough('');
                }}
              >
                <option value="e">{t('event')}</option>
                <option value="p">{t('page')}</option>
              </select>
              <input
                list={`journey-${kind}`}
                placeholder={kind === 'e' ? t('e.g. booking-request') : t('e.g. /contact')}
                value={value}
                onChange={e => {
                  setValue(e.target.value);
                  setThrough('');
                }}
              />
              <datalist id="journey-e">{events?.map(e => <option key={e.x} value={e.x} />)}</datalist>
              <datalist id="journey-p">{pages?.map(p => <option key={p.x} value={p.x} />)}</datalist>
            </>
          )}
        </div>
        <div className="journey-query">
          <span>{t('Source')}</span>
          <SourcePicker
            options={(referrers ?? []).map(r => r.x).filter(Boolean)}
            value={sources}
            onChange={v => {
              setSources(v);
              setThrough('');
            }}
          />
          <span>{t('Entry page')}</span>
          <select
            className="journey-entry"
            value={entryPage}
            onChange={e => {
              setEntryPage(e.target.value);
              setThrough('');
            }}
          >
            <option value="">{t('All entry pages')}</option>
            {entryOptions.map(p => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small">
          {t(
            'Each visit is shown as the pages it viewed and the events it triggered, in order. Use the filter above (referrer, UTM campaign, country, …) to look only at certain visitors, and click a step to follow only the visits that went through it.',
          )}
        </p>
      </section>

      {!data && loading && <Loading />}
      {data && data.visits === 0 && <Empty>{t('No visits match.')}</Empty>}
      {data && data.visits > 0 && (
        <>
          <div className="journey-summary muted">
            {t(data.visits === 1 ? '{n} visit' : '{n} visits', { n: formatLongNumber(data.visits) })}
            {contains && (
              <>
                {' '}
                {anchor === 'end' ? t('that reached') : t('after')} <b>{value}</b>
              </>
            )}
            {through && (
              <>
                {' '}
                · {t('{n} through the selected step', { n: formatLongNumber(data.shown) })}{' '}
                <button className="link-button" onClick={() => setThrough('')}>
                  {t('clear')}
                </button>
              </>
            )}
          </div>
          <section className="panel">
            <Sankey
              steps={data.steps}
              nodes={data.nodes}
              links={data.links}
              total={data.shown}
              selected={through}
              onSelect={id => setThrough(through === id ? '' : id)}
              columnTitle={i =>
                data.anchor === 'end' && contains ? (i === data.steps - 1 ? t('Goal') : (data.steps - 1 - i === 1 ? t('1 before') : t('{n} before', { n: data.steps - 1 - i }))) : i === 0 && !contains ? t('Entry') : t('Step {n}', { n: i + 1 })
              }
            />
          </section>
        </>
      )}
    </div>
  );
}
