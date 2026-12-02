import { useParams } from 'react-router-dom';
import { useApi } from '../api';
import { PageviewsChart } from '../components/charts';
import { WeeklyTraffic } from '../components/controls';
import { MetricsBar, TabbedMetrics, statsToMetrics } from '../components/metrics';
import { WorldMap } from '../components/WorldMap';
import { useDashboard } from '../hooks';
import { t } from '../i18n';

export function Overview() {
  const { websiteId = '' } = useParams();
  const { range, query } = useDashboard(websiteId);
  const { data: stats, loading } = useApi(`/websites/${websiteId}/stats`, query);
  const { data: series } = useApi(`/websites/${websiteId}/pageviews`, query);
  const { data: countries } = useApi(`/websites/${websiteId}/metrics`, { ...query, type: 'country', limit: 300 });

  return (
    <div className="page">
      <MetricsBar metrics={statsToMetrics(stats)} loading={loading} />
      <section className="panel">
        <PageviewsChart
          pageviews={series?.pageviews}
          sessions={series?.sessions}
          startAt={range.startAt}
          endAt={range.endAt}
          unit={range.unit}
        />
      </section>

      <div className="grid two">
        <TabbedMetrics
          websiteId={websiteId}
          heading={t('Pages')}
          tabs={[
            { id: 'path', label: t('Path') },
            { id: 'fullPath', label: t('URL') },
            { id: 'title', label: t('Title') },
            { id: 'entry', label: t('Entry') },
            { id: 'exit', label: t('Exit') },
          ]}
        />
        <TabbedMetrics
          websiteId={websiteId}
          heading={t('Sources')}
          tabs={[
            { id: 'referrer', label: t('Referrers') },
            { id: 'channel', label: t('Channels') },
            { id: 'utmSource', label: t('UTM source') },
            { id: 'utmCampaign', label: t('UTM campaign') },
          ]}
        />
      </div>

      <div className="grid two">
        <TabbedMetrics
          websiteId={websiteId}
          heading={t('Environment')}
          tabs={[
            { id: 'browser', label: t('Browsers') },
            { id: 'os', label: t('OS') },
            { id: 'device', label: t('Devices') },
            { id: 'screen', label: t('Screens') },
            { id: 'language', label: t('Languages') },
          ]}
        />
        <TabbedMetrics
          websiteId={websiteId}
          heading={t('Location')}
          tabs={[
            { id: 'country', label: t('Countries') },
            { id: 'region', label: t('Regions') },
            { id: 'city', label: t('Cities') },
          ]}
        />
      </div>

      <div className="grid two-one">
        <section className="panel map-panel">
          <WorldMap data={countries} />
        </section>
        <section className="panel">
          <h2 className="panel-title">{t('Traffic')}</h2>
          <WeeklyTraffic websiteId={websiteId} />
        </section>
      </div>

      <div className="grid two">
        <TabbedMetrics websiteId={websiteId} heading={t('Events')} tabs={[{ id: 'event', label: t('Events'), metricLabel: t('Count') }]} />
        <TabbedMetrics
          websiteId={websiteId}
          heading={t('Hosts')}
          tabs={[
            { id: 'hostname', label: t('Hostnames') },
            { id: 'tag', label: t('Tags') },
          ]}
        />
      </div>
    </div>
  );
}
