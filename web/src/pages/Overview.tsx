import { useParams } from 'react-router-dom';
import { useApi } from '../api';
import { PageviewsChart } from '../components/charts';
import { WebsiteControls, WeeklyTraffic } from '../components/controls';
import { MetricsBar, TabbedMetrics, statsToMetrics } from '../components/metrics';
import { WorldMap } from '../components/WorldMap';
import { useDashboard } from '../hooks';

export function Overview() {
  const { websiteId = '' } = useParams();
  const { range, query } = useDashboard(websiteId);
  const { data: stats, loading } = useApi(`/websites/${websiteId}/stats`, query);
  const { data: series } = useApi(`/websites/${websiteId}/pageviews`, query);
  const { data: countries } = useApi(`/websites/${websiteId}/metrics`, { ...query, type: 'country', limit: 300 });

  return (
    <div className="page">
      <WebsiteControls websiteId={websiteId} />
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
          heading="Pages"
          tabs={[
            { id: 'path', label: 'Path' },
            { id: 'fullPath', label: 'URL' },
            { id: 'title', label: 'Title' },
            { id: 'entry', label: 'Entry' },
            { id: 'exit', label: 'Exit' },
          ]}
        />
        <TabbedMetrics
          websiteId={websiteId}
          heading="Sources"
          tabs={[
            { id: 'referrer', label: 'Referrers' },
            { id: 'channel', label: 'Channels' },
            { id: 'utmSource', label: 'UTM source' },
            { id: 'utmCampaign', label: 'UTM campaign' },
          ]}
        />
      </div>

      <div className="grid two">
        <TabbedMetrics
          websiteId={websiteId}
          heading="Environment"
          tabs={[
            { id: 'browser', label: 'Browsers' },
            { id: 'os', label: 'OS' },
            { id: 'device', label: 'Devices' },
            { id: 'screen', label: 'Screens' },
            { id: 'language', label: 'Languages' },
          ]}
        />
        <TabbedMetrics
          websiteId={websiteId}
          heading="Location"
          tabs={[
            { id: 'country', label: 'Countries' },
            { id: 'region', label: 'Regions' },
            { id: 'city', label: 'Cities' },
          ]}
        />
      </div>

      <div className="grid two-one">
        <section className="panel map-panel">
          <WorldMap data={countries} />
        </section>
        <section className="panel">
          <h2 className="panel-title">Traffic</h2>
          <WeeklyTraffic websiteId={websiteId} />
        </section>
      </div>

      <div className="grid two">
        <TabbedMetrics websiteId={websiteId} heading="Events" tabs={[{ id: 'event', label: 'Events', metricLabel: 'Count' }]} />
        <TabbedMetrics
          websiteId={websiteId}
          heading="Hosts"
          tabs={[
            { id: 'hostname', label: 'Hostnames' },
            { id: 'tag', label: 'Tags' },
          ]}
        />
      </div>
    </div>
  );
}
