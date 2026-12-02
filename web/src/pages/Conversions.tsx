import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { isShared, useApi } from '../api';
import { MetricsBar } from '../components/metrics';
import { Empty, Loading, Tabs } from '../components/ui';
import { MetricLabel, formatLongNumber } from '../format';
import { useDashboard } from '../hooks';
import { getLang, t } from '../i18n';

export type Goal = { id: string; name: string; type: 'event' | 'path'; value: string };

type GoalRow = Goal & { converted: number; prev: number };
type Conversions = {
  visitors: number;
  converted: number;
  comparison: { visitors: number; converted: number };
  goals: GoalRow[];
  by: string;
  breakdown: { x: string | null; visitors: number; converted: number }[];
};

const BREAKDOWNS = [
  { id: 'channel', label: 'Channels', type: 'channel' },
  { id: 'referrer', label: 'Referrers', type: 'referrer' },
  { id: 'utmSource', label: 'UTM source', type: 'utmSource' },
  { id: 'utmMedium', label: 'UTM medium', type: 'utmMedium' },
  { id: 'utmCampaign', label: 'UTM campaign', type: 'utmCampaign' },
  { id: 'utmTerm', label: 'Keyword', type: 'utmTerm' },
  { id: 'entry', label: 'Landing page', type: 'path' },
] as const;
type By = (typeof BREAKDOWNS)[number]['id'];

const rate = (c: number, v: number) => (v ? Math.min(100, (c / v) * 100) : 0);
const fmtRate = (n: number) => (getLang() === 'de' ? `${n.toFixed(1).replace('.', ',')} %` : `${n.toFixed(1)}%`);

function RateCell({ value, max, avg }: { value: number; max: number; avg?: number }) {
  const tone = avg === undefined || avg === 0 ? '' : value >= avg * 1.2 ? ' good' : value <= avg * 0.8 ? ' bad' : '';
  return (
    <span className={`metric-row-pct${tone}`} title={avg ? t('Site average: {rate}', { rate: fmtRate(avg) }) : undefined}>
      <span className="bar" style={{ width: `${max ? (value / max) * 100 : 0}%` }} />
      <span className="pct-text">{fmtRate(value)}</span>
    </span>
  );
}

export function Conversions() {
  const { websiteId = '' } = useParams();
  const { query } = useDashboard(websiteId);
  const [goal, setGoal] = useState<string>('');
  const [by, setBy] = useState<By>('channel');
  const { data, loading } = useApi<Conversions>(`/websites/${websiteId}/conversions`, { ...query, compare: 'prev', goal, by });

  const metrics = useMemo(() => {
    if (!data) return null;
    const c = data.comparison;
    return [
      { label: t('Visitors'), value: data.visitors, prev: c.visitors },
      { label: t('Converted'), value: data.converted, prev: c.converted },
      { label: t('Conversion rate'), value: rate(data.converted, data.visitors), prev: rate(c.converted, c.visitors), format: fmtRate },
    ];
  }, [data]);

  if (data && data.goals.length === 0) {
    return (
      <div className="page">
        <section className="panel">
          <Empty>
            <p>{t('No goals yet. Mark a custom event (e.g. a contact form submit) or a page (e.g. /thank-you) as a conversion.')}</p>
            {!isShared() && (
              <Link className="button" to={`/websites/${websiteId}/settings?tab=goals`}>
                {t('Set up goals')}
              </Link>
            )}
          </Empty>
        </section>
      </div>
    );
  }

  const selected = data?.goals.find(g => g.id === goal);
  const breakdownType = BREAKDOWNS.find(b => b.id === by)!.type;
  const rows = data?.breakdown ?? [];
  const avgRate = data ? rate(data.converted, data.visitors) : 0;
  const maxRate = Math.max(0, ...rows.map(r => rate(r.converted, r.visitors)));
  const maxGoalRate = Math.max(0, ...(data?.goals ?? []).map(g => rate(g.converted, data!.visitors)));

  return (
    <div className="page">
      <MetricsBar metrics={metrics} loading={loading} />
      <div className="grid one-two">
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">{t('Goals')}</h2>
            {!isShared() && (
              <Link className="button small" to={`/websites/${websiteId}/settings?tab=goals`}>
                {t('Edit goals')}
              </Link>
            )}
          </div>
          {!data && <Loading />}
          {data && (
            <div className="metric-rows">
              <div className="conv-row header">
                <span>{t('Goal')}</span>
                <span className="metric-row-value">{t('Converted')}</span>
                <span className="metric-row-value">{t('Rate')}</span>
              </div>
              <div className={`conv-row clickable${goal === '' ? ' selected' : ''}`} onClick={() => setGoal('')}>
                <span className="metric-row-label">
                  <b>{t('All goals')}</b>
                </span>
                <span className="metric-row-value">{formatLongNumber(data.converted)}</span>
                <span className="metric-row-value muted">{fmtRate(rate(data.converted, data.visitors))}</span>
              </div>
              {data.goals.map(g => (
                <div key={g.id} className={`conv-row clickable${goal === g.id ? ' selected' : ''}`} onClick={() => setGoal(g.id)}>
                  <span className="metric-row-label">
                    <span className={`badge${g.type === 'event' ? ' event' : ''}`}>{g.type === 'event' ? t('Event') : t('Page')}</span> {g.name}
                    {g.name !== g.value && <span className="muted small"> · {g.value}</span>}
                  </span>
                  <span className="metric-row-value">{formatLongNumber(g.converted)}</span>
                  <RateCell value={rate(g.converted, data.visitors)} max={maxGoalRate} />
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2 className="panel-title">
              {t('Where conversions come from')}{selected && <span className="muted"> · {selected.name}</span>}
            </h2>
          </div>
          <Tabs tabs={BREAKDOWNS.map(b => ({ id: b.id, label: t(b.label) }))} value={by} onChange={setBy} />
          {!data && <Loading />}
          {data && rows.length === 0 && <Empty />}
          {data && rows.length > 0 && (
            <div className="metric-rows">
              <div className="conv-row wide header">
                <span />
                <span className="metric-row-value">{t('Visitors')}</span>
                <span className="metric-row-value">{t('Converted')}</span>
                <span className="metric-row-value">{t('Rate')}</span>
              </div>
              {rows.map((r, i) => (
                <div key={`${r.x}-${i}`} className="conv-row wide">
                  <span className="metric-row-label">
                    {r.x === null ? <span className="muted">{by === 'referrer' ? t('(direct / none)') : t('(none)')}</span> : <MetricLabel type={breakdownType} value={r.x} />}
                  </span>
                  <span className="metric-row-value muted">{formatLongNumber(r.visitors)}</span>
                  <span className="metric-row-value">{formatLongNumber(r.converted)}</span>
                  <RateCell value={rate(r.converted, r.visitors)} max={maxRate} avg={avgRate} />
                </div>
              ))}
            </div>
          )}
          {by === 'utmTerm' && (
            <p className="muted small hint">
              {t('Google Ads does not put the search keyword into the URL by itself. Add this as')} <b>{t('Final URL suffix')}</b>{' '}
              {t('in your Google Ads account (Microsoft Ads supports the same placeholders):')}
              <code className="block">utm_source=google&amp;utm_medium=cpc&amp;utm_campaign={'{campaignid}'}&amp;utm_term={'{keyword}'}</code>
              {t('Organic Google searches never pass the keyword; use Google Search Console for those.')}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
