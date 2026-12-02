import { useState } from 'react';
import { Sankey, SankeyLink, SankeyNode } from '../components/Sankey';
import { useParams } from 'react-router-dom';
import { useApi } from '../api';
import { Empty, Loading } from '../components/ui';
import { formatLongNumber } from '../format';
import { useDashboard } from '../hooks';

type Step = { type: 'page' | 'event'; value: string };
type JourneyData = {
  visits: number;
  shown: number;
  steps: number;
  anchor: 'start' | 'end';
  nodes: SankeyNode[];
  links: SankeyLink[];
  paths: { steps: Step[]; count: number }[];
};

function StepLabel({ s }: { s: Step }) {
  return s.type === 'event' ? (
    <span className="step event">
      <span className="badge event">Event</span> {s.value}
    </span>
  ) : (
    <span className="step">{s.value}</span>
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
  const contains = mode !== 'all' && value.trim() ? `${kind}:${value.trim()}` : '';

  const { data, loading } = useApi<JourneyData>(`/websites/${websiteId}/journeys`, {
    ...query,
    steps,
    contains,
    anchor: contains ? anchor : undefined,
    through: through || undefined,
  });
  const { data: events } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...query, type: 'event', limit: 50 });
  const { data: pages } = useApi<{ x: string }[]>(`/websites/${websiteId}/metrics`, { ...query, type: 'path', limit: 50 });

  const base = data?.shown || 1;
  const pct = (n: number) => `${((n / base) * 100).toFixed(n / base < 0.1 ? 1 : 0)}%`;

  return (
    <div className="page">
      <section className="panel journey-controls">
        <div className="journey-query">
          <span>Show</span>
          <select value={steps} onChange={e => setSteps(Number(e.target.value))}>
            {[3, 4, 5, 6, 7, 8].map(n => (
              <option key={n} value={n}>
                {n} steps
              </option>
            ))}
          </select>
          <span>of visits</span>
          <select
            value={mode}
            onChange={e => {
              setMode(e.target.value as 'all' | 'end' | 'start');
              setThrough('');
            }}
          >
            <option value="all">from the start</option>
            <option value="end">leading to</option>
            <option value="start">after</option>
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
                <option value="e">event</option>
                <option value="p">page</option>
              </select>
              <input
                list={`journey-${kind}`}
                placeholder={kind === 'e' ? 'e.g. booking-request' : 'e.g. /contact'}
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
        <p className="muted small">
          Each visit is shown as the pages it viewed and the events it triggered, in order. Use the filter above (referrer, UTM
          campaign, country, …) to look only at certain visitors, and click a step to follow only the visits that went through it.
        </p>
      </section>

      {!data && loading && <Loading />}
      {data && data.visits === 0 && <Empty>No visits match.</Empty>}
      {data && data.visits > 0 && (
        <>
          <div className="journey-summary muted">
            {formatLongNumber(data.visits)} visits
            {contains && (
              <>
                {' '}
                {anchor === 'end' ? 'that reached' : 'after'} <b>{value}</b>
              </>
            )}
            {through && (
              <>
                {' '}
                · {formatLongNumber(data.shown)} through the selected step{' '}
                <button className="link-button" onClick={() => setThrough('')}>
                  clear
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
                data.anchor === 'end' && contains ? (i === data.steps - 1 ? 'Goal' : `${data.steps - 1 - i} before`) : i === 0 && !contains ? 'Entry' : `Step ${i + 1}`
              }
            />
          </section>
          <section className="panel">
            <h2 className="panel-title">Most common journeys</h2>
            <div className="journey-paths">
              {data.paths.map((p, i) => (
                <div key={i} className="journey-path">
                  <div className="journey-steps">
                    {p.steps.map((s, k) => (
                      <span key={k} className="journey-step-wrap">
                        {k > 0 && <span className="arrow">→</span>}
                        <StepLabel s={s} />
                      </span>
                    ))}
                  </div>
                  <span className="metric-row-value">{formatLongNumber(p.count)}</span>
                  <span className="muted journey-pct">{pct(p.count)}</span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
