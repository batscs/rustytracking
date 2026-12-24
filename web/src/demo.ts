import { buckets, type Unit } from './dates';
import { DEFAULT_SHARE_PAGES, SHARE_PAGES } from './pages/Sharing';

type Params = Record<string, string | number | boolean | undefined | null>;

const ALL_DEMO_PAGES = SHARE_PAGES.map(([k]) => k);

export type DemoShareConfig = {
  enabled: boolean;
  sharePages: string[] | null;
  shareSessionPrivacy: boolean;
  shareTheme: string | null;
  shareLang: string | null;
};

let demoCfg: DemoShareConfig = {
  enabled: true,
  sharePages: ALL_DEMO_PAGES,
  shareSessionPrivacy: false,
  shareTheme: 'dark',
  shareLang: null,
};

export function setDemoConfig(cfg: Partial<DemoShareConfig>) {
  demoCfg = {
    enabled: cfg.enabled ?? true,
    sharePages: cfg.sharePages === undefined ? ALL_DEMO_PAGES : cfg.sharePages,
    shareSessionPrivacy: !!cfg.shareSessionPrivacy,
    shareTheme: cfg.shareTheme ?? 'dark',
    shareLang: cfg.shareLang ?? null,
  };
}

function numParam(params: Params | undefined, k: string, fallback: number): number {
  const v = Number(params?.[k]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function coarseIso(ms: number): string {
  const SIX_HOURS = 6 * 3_600_000;
  return new Date(Math.floor(ms / SIX_HOURS) * SIX_HOURS).toISOString();
}

function daysBetween(startMs: number, endMs: number): string[] {
  const out: string[] = [];
  const d = new Date(startMs);
  d.setUTCHours(12, 0, 0, 0);
  const end = new Date(endMs);
  end.setUTCHours(12, 0, 0, 0);
  while (d <= end && out.length < 400) {
    out.push(isoDate(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function wave(i: number, base: number, amp: number): number {
  return Math.max(0, Math.round(base + Math.sin(i * 0.65) * amp + Math.cos(i * 0.27) * (amp * 0.4)));
}

const METRICS_BY_TYPE: Record<string, { x: string; y: number }[]> = {
  path: [
    { x: '/', y: 1840 },
    { x: '/leistungen', y: 920 },
    { x: '/projekte', y: 690 },
    { x: '/ueber-uns', y: 540 },
    { x: '/karriere', y: 410 },
    { x: '/blog', y: 315 },
    { x: '/kontakt', y: 245 },
    { x: '/danke', y: 112 },
  ],
  fullPath: [
    { x: '/?utm_source=linkedin', y: 340 },
    { x: '/leistungen', y: 920 },
    { x: '/projekte', y: 690 },
    { x: '/karriere', y: 410 },
    { x: '/kontakt', y: 245 },
  ],
  title: [
    { x: 'Muster GmbH – Digitale Lösungen & Beratung', y: 1840 },
    { x: 'Leistungen – Muster GmbH', y: 920 },
    { x: 'Referenzen & Projekte – Muster GmbH', y: 690 },
    { x: 'Über uns – Muster GmbH', y: 540 },
    { x: 'Karriere – Muster GmbH', y: 410 },
  ],
  entry: [
    { x: '/', y: 1420 },
    { x: '/leistungen', y: 490 },
    { x: '/projekte', y: 430 },
    { x: '/blog', y: 260 },
    { x: '/karriere', y: 180 },
  ],
  exit: [
    { x: '/danke', y: 112 },
    { x: '/kontakt', y: 420 },
    { x: '/', y: 580 },
    { x: '/leistungen', y: 410 },
    { x: '/projekte', y: 290 },
  ],
  referrer: [
    { x: 'google.com', y: 1210 },
    { x: 'bing.com', y: 245 },
    { x: 'linkedin.com', y: 190 },
    { x: 'chatgpt.com', y: 92 },
    { x: 'mittelstand-portal.de', y: 68 },
    { x: 'perplexity.ai', y: 41 },
  ],
  channel: [
    { x: 'organicSearch', y: 1455 },
    { x: 'direct', y: 760 },
    { x: 'organicSocial', y: 215 },
    { x: 'email', y: 185 },
    { x: 'ai', y: 133 },
    { x: 'referral', y: 98 },
  ],
  utmSource: [
    { x: 'linkedin', y: 185 },
    { x: 'newsletter', y: 112 },
    { x: 'google', y: 84 },
  ],
  utmMedium: [
    { x: 'social', y: 185 },
    { x: 'email', y: 112 },
    { x: 'cpc', y: 84 },
  ],
  utmCampaign: [
    { x: 'q4-beratung', y: 195 },
    { x: 'recruiting-2026', y: 142 },
  ],
  utmTerm: [
    { x: 'it beratung mittelstand', y: 52 },
    { x: 'prozessautomatisierung', y: 32 },
  ],
  browser: [
    { x: 'chrome', y: 1120 },
    { x: 'safari', y: 890 },
    { x: 'firefox', y: 410 },
    { x: 'edge', y: 265 },
    { x: 'ios', y: 161 },
  ],
  os: [
    { x: 'Windows 10', y: 890 },
    { x: 'iOS', y: 740 },
    { x: 'Mac OS', y: 650 },
    { x: 'Android OS', y: 415 },
    { x: 'Linux', y: 151 },
  ],
  device: [
    { x: 'desktop', y: 1380 },
    { x: 'mobile', y: 1155 },
    { x: 'laptop', y: 230 },
    { x: 'tablet', y: 81 },
  ],
  screen: [
    { x: '1920x1080', y: 780 },
    { x: '390x844', y: 540 },
    { x: '1440x900', y: 420 },
    { x: '2560x1440', y: 310 },
  ],
  language: [
    { x: 'de-DE', y: 2290 },
    { x: 'de-AT', y: 245 },
    { x: 'de-CH', y: 175 },
    { x: 'en-US', y: 136 },
  ],
  country: [
    { x: 'DE', y: 2280 },
    { x: 'AT', y: 240 },
    { x: 'CH', y: 185 },
    { x: 'NL', y: 74 },
    { x: 'DK', y: 42 },
    { x: 'GB', y: 25 },
  ],
  region: [
    { x: 'DE-NW', y: 690 },
    { x: 'DE-BY', y: 480 },
    { x: 'DE-BW', y: 380 },
    { x: 'DE-BE', y: 310 },
    { x: 'DE-HH', y: 240 },
  ],
  city: [
    { x: 'München', y: 510 },
    { x: 'Frankfurt am Main', y: 420 },
    { x: 'Hamburg', y: 360 },
    { x: 'Berlin', y: 295 },
    { x: 'Wien', y: 145 },
    { x: 'Zürich', y: 120 },
  ],
  event: [
    { x: 'brochure-download', y: 384 },
    { x: 'contact-submit', y: 148 },
    { x: 'call-click', y: 94 },
    { x: 'newsletter-signup', y: 62 },
  ],
  hostname: [{ x: 'muster-gmbh.de', y: 2846 }],
  tag: [
    { x: 'landing-v2', y: 1420 },
    { x: 'landing-v1', y: 1310 },
  ],
};

function demoSessions(now: number, privacy: boolean) {
  const fmt = (ms: number) => (privacy ? coarseIso(ms) : new Date(ms).toISOString());
  return [
    {
      id: 'demo-s1-a8f4c12e',
      websiteId: 'demo',
      browser: privacy ? null : 'chrome',
      os: privacy ? null : 'Windows 10',
      device: 'desktop',
      screen: privacy ? null : '1920x1080',
      language: privacy ? null : 'de-DE',
      country: 'DE',
      region: 'DE-BY',
      city: 'München',
      distinctId: null,
      firstAt: fmt(now - 2 * 3600_000),
      lastAt: fmt(now - 18 * 60_000),
      createdAt: fmt(now - 18 * 60_000),
      visits: 2,
      views: 6,
      events: 2,
      totaltime: 340,
      referrerDomain: 'google.com',
      privacy,
    },
    {
      id: 'demo-s2-7b91e20a',
      websiteId: 'demo',
      browser: privacy ? null : 'safari',
      os: privacy ? null : 'iOS',
      device: 'mobile',
      screen: privacy ? null : '390x844',
      language: privacy ? null : 'de-DE',
      country: 'DE',
      region: 'DE-HE',
      city: 'Frankfurt am Main',
      distinctId: null,
      firstAt: fmt(now - 5 * 3600_000),
      lastAt: fmt(now - 45 * 60_000),
      createdAt: fmt(now - 45 * 60_000),
      visits: 1,
      views: 4,
      events: 1,
      totaltime: 215,
      referrerDomain: 'bing.com',
      privacy,
    },
    {
      id: 'demo-s3-44c0d981',
      websiteId: 'demo',
      browser: privacy ? null : 'firefox',
      os: privacy ? null : 'Mac OS',
      device: 'laptop',
      screen: privacy ? null : '1440x900',
      language: privacy ? null : 'de-AT',
      country: 'AT',
      region: 'AT-9',
      city: 'Wien',
      distinctId: null,
      firstAt: fmt(now - 14 * 3600_000),
      lastAt: fmt(now - 9 * 3600_000),
      createdAt: fmt(now - 9 * 3600_000),
      visits: 1,
      views: 5,
      events: 1,
      totaltime: 280,
      referrerDomain: 'chatgpt.com',
      privacy,
    },
    {
      id: 'demo-s4-19e7b53f',
      websiteId: 'demo',
      browser: privacy ? null : 'chrome',
      os: privacy ? null : 'Android OS',
      device: 'mobile',
      screen: privacy ? null : '412x915',
      language: privacy ? null : 'de-CH',
      country: 'CH',
      region: 'CH-ZH',
      city: 'Zürich',
      distinctId: null,
      firstAt: fmt(now - 28 * 3600_000),
      lastAt: fmt(now - 22 * 3600_000),
      createdAt: fmt(now - 22 * 3600_000),
      visits: 3,
      views: 9,
      events: 3,
      totaltime: 510,
      referrerDomain: 'linkedin.com',
      privacy,
    },
  ];
}

export function isDemoRequest(path: string, shareToken: string | null): boolean {
  return shareToken === 'demo' || path.startsWith('/websites/demo') || path.startsWith('/realtime/demo');
}

export function handleDemoApi(path: string, params?: Params): any {
  const now = Date.now();
  const startAt = numParam(params, 'startAt', now - 7 * 86_400_000);
  const endAt = numParam(params, 'endAt', now);
  const unit = ((params?.unit as Unit) || 'day') as Unit;

  if (path === '/websites/demo') {
    return {
      id: 'demo',
      name: 'Muster GmbH',
      domain: 'muster-gmbh.de',
      createdAt: new Date(now - 365 * 86_400_000).toISOString(),
      uptimeOn: true,
      speedOn: true,
      searchOn: true,
      bingOn: true,
      sharePages: demoCfg.sharePages ?? DEFAULT_SHARE_PAGES,
      shareSessionPrivacy: demoCfg.shareSessionPrivacy,
      shareTheme: demoCfg.shareTheme,
      shareLang: demoCfg.shareLang,
      botFilter: 'strict',
    };
  }

  if (path === '/websites/demo/daterange') {
    return {
      startDate: new Date(now - 180 * 86_400_000).toISOString(),
      endDate: new Date(now).toISOString(),
    };
  }

  if (path === '/websites/demo/active') {
    return { visitors: 14 };
  }

  if (path === '/websites/demo/stats') {
    return {
      pageviews: 6840,
      visitors: 2846,
      visits: 3420,
      bounces: 1180,
      totaltime: 492480,
      comparison: {
        pageviews: 5910,
        visitors: 2490,
        visits: 2980,
        bounces: 1120,
        totaltime: 418000,
      },
    };
  }

  if (path === '/websites/demo/pageviews') {
    const labels = buckets(startAt, endAt, unit);
    return {
      pageviews: labels.map((x, i) => ({ x, y: wave(i, 230, 75) })),
      sessions: labels.map((x, i) => ({ x, y: wave(i, 105, 34) })),
    };
  }

  if (path === '/websites/demo/metrics') {
    const type = String(params?.type || 'path');
    const limit = numParam(params, 'limit', 50);
    return (METRICS_BY_TYPE[type] ?? []).slice(0, limit);
  }

  if (path === '/websites/demo/events') {
    const allRows = [
      { id: '901', sessionId: 'demo-s1-a8f4c12e', createdAt: new Date(now - 18 * 60_000).toISOString(), urlPath: '/kontakt', eventType: 2, eventName: 'contact-submit', country: 'DE', city: 'München', hasData: true },
      { id: '902', sessionId: 'demo-s1-a8f4c12e', createdAt: new Date(now - 21 * 60_000).toISOString(), urlPath: '/leistungen', eventType: 1, eventName: null, country: 'DE', city: 'München', hasData: false },
      { id: '903', sessionId: 'demo-s2-7b91e20a', createdAt: new Date(now - 45 * 60_000).toISOString(), urlPath: '/projekte', eventType: 2, eventName: 'brochure-download', country: 'DE', city: 'Frankfurt am Main', hasData: true },
      { id: '904', sessionId: 'demo-s2-7b91e20a', createdAt: new Date(now - 49 * 60_000).toISOString(), urlPath: '/projekte', eventType: 1, eventName: null, country: 'DE', city: 'Frankfurt am Main', hasData: false },
      { id: '905', sessionId: 'demo-s3-44c0d981', createdAt: new Date(now - 9 * 3600_000).toISOString(), urlPath: '/kontakt', eventType: 2, eventName: 'call-click', country: 'AT', city: 'Wien', hasData: false },
      { id: '906', sessionId: 'demo-s4-19e7b53f', createdAt: new Date(now - 22 * 3600_000).toISOString(), urlPath: '/blog', eventType: 2, eventName: 'newsletter-signup', country: 'CH', city: 'Zürich', hasData: true },
    ];
    const q = String(params?.search ?? '').trim().toLowerCase();
    const rows = allRows.filter(r => {
      if (Number(params?.eventType) === 2 && r.eventType !== 2) return false;
      if (q && !(r.eventName ?? '').toLowerCase().includes(q) && !r.urlPath.toLowerCase().includes(q)) return false;
      return true;
    });
    return { data: rows, count: rows.length, page: 1, pageSize: 30 };
  }

  if (path === '/websites/demo/events/series') {
    const labels = buckets(startAt, endAt, unit);
    const names = ['brochure-download', 'contact-submit', 'call-click', 'newsletter-signup'];
    const out: { x: string; t: string; y: number }[] = [];
    labels.forEach((t, i) => {
      names.forEach((x, j) => {
        out.push({ x, t, y: wave(i + j * 2, 18 - j * 3, 7) });
      });
    });
    return out;
  }

  if (path === '/websites/demo/events/stats') {
    return { data: { events: 688, uniqueEvents: 4, visitors: 540, visits: 618 } };
  }

  if (path === '/websites/demo/event-data/properties') {
    return [
      { eventName: 'brochure-download', propertyName: 'document', total: 384 },
      { eventName: 'contact-submit', propertyName: 'topic', total: 148 },
      { eventName: 'call-click', propertyName: 'location', total: 94 },
    ];
  }

  if (path === '/websites/demo/event-data/values') {
    const prop = String(params?.propertyName || 'document');
    if (prop === 'topic') {
      return [
        { value: 'Projektanfrage', total: 74 },
        { value: 'Beratung', total: 48 },
        { value: 'Bewerbung', total: 26 },
      ];
    }
    if (prop === 'location') {
      return [
        { value: 'Header', total: 56 },
        { value: 'Kontaktseite', total: 38 },
      ];
    }
    return [
      { value: 'Leistungsübersicht 2026 (PDF)', total: 214 },
      { value: 'Fallstudie Digitalisierung (PDF)', total: 170 },
    ];
  }

  if (path.startsWith('/websites/demo/event-data/')) {
    return [
      { dataKey: 'topic', stringValue: 'Projektanfrage' },
      { dataKey: 'document', stringValue: 'Leistungsübersicht 2026 (PDF)' },
    ];
  }

  if (path === '/websites/demo/goals') {
    return [
      { id: 'g1', name: 'Kontaktformular', type: 'event', value: 'contact-submit' },
      { id: 'g2', name: 'Broschüre heruntergeladen', type: 'event', value: 'brochure-download' },
      { id: 'g3', name: 'Anfrage bestätigt', type: 'path', value: '/danke' },
    ];
  }

  if (path === '/websites/demo/conversions') {
    const by = String(params?.by || 'channel');
    const breakdownMap: Record<string, { x: string | null; visitors: number; converted: number }[]> = {
      channel: [
        { x: 'organicSearch', visitors: 1455, converted: 156 },
        { x: 'email', visitors: 185, converted: 28 },
        { x: 'direct', visitors: 760, converted: 64 },
        { x: 'ai', visitors: 133, converted: 14 },
        { x: 'organicSocial', visitors: 215, converted: 12 },
        { x: 'referral', visitors: 98, converted: 8 },
      ],
      referrer: [
        { x: 'google.com', visitors: 1210, converted: 132 },
        { x: 'bing.com', visitors: 245, converted: 24 },
        { x: 'linkedin.com', visitors: 190, converted: 11 },
        { x: 'chatgpt.com', visitors: 92, converted: 10 },
      ],
      entry: [
        { x: '/leistungen', visitors: 490, converted: 98 },
        { x: '/projekte', visitors: 430, converted: 62 },
        { x: '/', visitors: 1420, converted: 94 },
        { x: '/karriere', visitors: 180, converted: 28 },
      ],
    };
    return {
      visitors: 2846,
      converted: 282,
      comparison: { visitors: 2490, converted: 224 },
      goals: [
        { id: 'g1', name: 'Kontaktformular', type: 'event', value: 'contact-submit', converted: 148, prev: 118 },
        { id: 'g3', name: 'Anfrage bestätigt', type: 'path', value: '/danke', converted: 112, prev: 88 },
        { id: 'g2', name: 'Broschüre heruntergeladen', type: 'event', value: 'brochure-download', converted: 84, prev: 66 },
      ],
      by,
      breakdown: breakdownMap[by] ?? breakdownMap.channel,
    };
  }

  if (path === '/websites/demo/journeys') {
    return {
      visits: 1420,
      shown: 1420,
      steps: numParam(params, 'steps', 5),
      anchor: 'end',
      nodes: [
        { id: '0:p:/', step: 0, kind: 'page', name: '/', count: 1420 },
        { id: '1:p:/leistungen', step: 1, kind: 'page', name: '/leistungen', count: 520 },
        { id: '1:p:/projekte', step: 1, kind: 'page', name: '/projekte', count: 490 },
        { id: '1:p:/karriere', step: 1, kind: 'page', name: '/karriere', count: 220 },
        { id: '2:p:/kontakt', step: 2, kind: 'page', name: '/kontakt', count: 380 },
        { id: '2:e:brochure-download', step: 2, kind: 'event', name: 'brochure-download', count: 210 },
        { id: '3:e:contact-submit', step: 3, kind: 'event', name: 'contact-submit', count: 148 },
        { id: '3:p:/danke', step: 3, kind: 'page', name: '/danke', count: 112 },
      ],
      links: [
        { source: '0:p:/', target: '1:p:/leistungen', value: 520 },
        { source: '0:p:/', target: '1:p:/projekte', value: 490 },
        { source: '0:p:/', target: '1:p:/karriere', value: 220 },
        { source: '1:p:/leistungen', target: '2:p:/kontakt', value: 230 },
        { source: '1:p:/projekte', target: '2:p:/kontakt', value: 150 },
        { source: '1:p:/projekte', target: '2:e:brochure-download', value: 210 },
        { source: '2:p:/kontakt', target: '3:e:contact-submit', value: 148 },
        { source: '2:p:/kontakt', target: '3:p:/danke', value: 112 },
      ],
    };
  }

  if (path === '/websites/demo/sessions/weekly') {
    const grid: number[][] = [];
    for (let d = 0; d < 7; d++) {
      const row: number[] = [];
      for (let h = 0; h < 24; h++) {
        const dayBoost = d >= 1 && d <= 5 ? 1.35 : 0.65;
        const hourBoost = h >= 8 && h <= 18 ? (h >= 9 && h <= 16 ? 19 : 11) : 2;
        row.push(Math.round(hourBoost * dayBoost + ((d * 3 + h) % 5)));
      }
      grid.push(row);
    }
    return grid;
  }

  if (path === '/websites/demo/sessions/stats') {
    return {
      pageviews: { value: 6840 },
      visitors: { value: 2846 },
      visits: { value: 3420 },
      countries: { value: 6 },
      events: { value: 688 },
    };
  }

  if (path === '/websites/demo/sessions') {
    const list = demoSessions(now, demoCfg.shareSessionPrivacy);
    return { data: list, count: list.length, page: 1, pageSize: 25, privacy: demoCfg.shareSessionPrivacy };
  }

  if (path.startsWith('/websites/demo/sessions/')) {
    const rest = path.slice('/websites/demo/sessions/'.length);
    const [sid, sub] = rest.split('/');
    const privacy = demoCfg.shareSessionPrivacy;
    const found = demoSessions(now, privacy).find(s => s.id === sid) ?? demoSessions(now, privacy)[0];
    if (sub === 'activity') {
      const fmt = (ms: number) => (privacy ? coarseIso(ms) : new Date(ms).toISOString());
      return [
        { createdAt: fmt(now - 18 * 60_000), urlPath: '/kontakt', urlQuery: null, referrerDomain: null, eventId: '901', eventType: 2, eventName: 'contact-submit', visitId: 'v1', hostname: 'muster-gmbh.de', pageTitle: 'Kontakt', hasData: true },
        { createdAt: fmt(now - 21 * 60_000), urlPath: '/leistungen', urlQuery: null, referrerDomain: null, eventId: '902', eventType: 1, eventName: null, visitId: 'v1', hostname: 'muster-gmbh.de', pageTitle: 'Leistungen – Muster GmbH', hasData: false },
        { createdAt: fmt(now - 24 * 60_000), urlPath: '/', urlQuery: null, referrerDomain: 'google.com', eventId: '903', eventType: 1, eventName: null, visitId: 'v1', hostname: 'muster-gmbh.de', pageTitle: 'Muster GmbH', hasData: false },
      ];
    }
    if (sub === 'properties') {
      return [];
    }
    return found;
  }

  if (path === '/realtime/demo') {
    const start = Math.floor(now / 60_000) * 60_000 - 30 * 60_000;
    const labels = buckets(start, now, 'minute');
    return {
      totals: { views: 84, visitors: 29, events: 19, countries: 4 },
      series: {
        views: labels.map((x, i) => ({ x, y: (i % 4) + 1 })),
        visitors: labels.map((x, i) => ({ x, y: (i % 3) + 1 })),
      },
      events: [
        { __type: 'pageview', sessionId: 'demo-s1-a8f4c12e', eventName: null, createdAt: new Date(now - 40_000).toISOString(), browser: 'chrome', os: 'Windows 10', device: 'desktop', country: 'DE', urlPath: '/leistungen', referrerDomain: 'google.com' },
        { __type: 'event', sessionId: 'demo-s1-a8f4c12e', eventName: 'brochure-download', createdAt: new Date(now - 95_000).toISOString(), browser: 'chrome', os: 'Windows 10', device: 'desktop', country: 'DE', urlPath: '/projekte', referrerDomain: null },
        { __type: 'session', sessionId: 'demo-s2-7b91e20a', eventName: null, createdAt: new Date(now - 140_000).toISOString(), browser: 'safari', os: 'iOS', device: 'mobile', country: 'DE', urlPath: '/', referrerDomain: 'bing.com' },
        { __type: 'pageview', sessionId: 'demo-s3-44c0d981', eventName: null, createdAt: new Date(now - 220_000).toISOString(), browser: 'firefox', os: 'Mac OS', device: 'laptop', country: 'AT', urlPath: '/kontakt', referrerDomain: 'chatgpt.com' },
      ],
      urls: { '/leistungen': 28, '/projekte': 22, '/': 19, '/kontakt': 15 },
      referrers: { 'google.com': 16, 'bing.com': 5, 'chatgpt.com': 3 },
      countries: { DE: 22, AT: 4, CH: 2, NL: 1 },
    };
  }

  if (path === '/websites/demo/uptime') {
    const count = 60;
    const width = Math.max(60_000, Math.floor((endAt - startAt) / count));
    const series = Array.from({ length: count }, (_, i) => ({
      t: new Date(startAt + i * width).toISOString(),
      checks: 60,
      failures: i === 22 ? 1 : 0,
      avg: 118 + ((i * 17) % 45),
      max: 195 + ((i * 23) % 80),
    }));
    return {
      enabled: true,
      url: 'https://muster-gmbh.de',
      interval: 60,
      ssl: { valid: true, checkedAt: new Date(now - 55_000).toISOString() },
      down: false,
      checks: 3600,
      failures: 1,
      availability: 99.97,
      avgMs: 136,
      last: { t: new Date(now - 55_000).toISOString(), status: 200, ms: 124 },
      series,
      incidents: [
        {
          start: new Date(now - 4 * 86_400_000).toISOString(),
          end: new Date(now - 4 * 86_400_000 + 180_000).toISOString(),
          durationMs: 180_000,
          reason: 'HTTP 502',
          note: null,
          manual: false,
          category: { name: 'Maintenance', color: '#5c8fb8', planned: true },
        },
      ],
    };
  }

  if (path === '/websites/demo/pagespeed') {
    const strategy = params?.strategy === 'desktop' ? 'desktop' : 'mobile';
    const isDesktop = strategy === 'desktop';
    const history = Array.from({ length: 14 }, (_, i) => ({
      t: new Date(now - (13 - i) * 86_400_000).toISOString(),
      performance: (isDesktop ? 98 : 92) + (i % 3),
      accessibility: 98,
      bestPractices: 100,
      seo: 96,
      fcp: isDesktop ? 620 : 1240,
      si: isDesktop ? 980 : 1960,
      lcp: isDesktop ? 1050 : 1890,
      tbt: isDesktop ? 35 : 95,
      cls: 0.02,
    }));
    return {
      enabled: true,
      error: null,
      strategy,
      strategies: ['mobile', 'desktop'],
      latest: history[history.length - 1],
      history,
    };
  }

  if (path === '/websites/demo/search') {
    const days = daysBetween(startAt, Math.min(endAt, now - 2 * 86_400_000));
    const series = days.map((date, i) => ({
      date,
      clicks: wave(i, 48, 16),
      impressions: wave(i, 1280, 310),
      position: Number((7.4 - Math.sin(i * 0.2) * 0.6).toFixed(1)),
    }));
    return {
      connected: true,
      configured: true,
      property: 'sc-domain:muster-gmbh.de',
      syncedAt: new Date(now - 4 * 3600_000).toISOString(),
      dataUntil: days[days.length - 1] ?? isoDate(new Date(now - 2 * 86_400_000)),
      inspectedAt: new Date(now - 2 * 86_400_000).toISOString(),
      error: null,
      range: { start: days[0] ?? isoDate(new Date(startAt)), end: days[days.length - 1] ?? isoDate(new Date(endAt)), days: days.length },
      totals: { clicks: 1380, impressions: 36400, ctr: 0.0379, position: 7.2 },
      prev: { clicks: 1140, impressions: 31900, ctr: 0.0357, position: 8.1 },
      googleVisitors: 1210,
      conversions: 132,
      series,
      actions: [{ id: 1, date: days[Math.floor(days.length / 2)] ?? isoDate(new Date(now - 10 * 86_400_000)), kind: 'nearTop', label: 'it beratung mittelstand' }],
      queries: [
        { query: 'muster gmbh', page: '/', clicks: 410, impressions: 1620, ctr: 0.253, position: 1.2, prevPosition: 1.3, prevClicks: 380 },
        { query: 'it beratung mittelstand', page: '/leistungen', clicks: 265, impressions: 4850, ctr: 0.0546, position: 3.4, prevPosition: 5.2, prevClicks: 175 },
        { query: 'prozessautomatisierung agentur', page: '/projekte', clicks: 210, impressions: 5400, ctr: 0.0389, position: 4.8, prevPosition: 6.1, prevClicks: 155 },
        { query: 'digitalisierung projektpartner', page: '/ueber-uns', clicks: 145, impressions: 4120, ctr: 0.0352, position: 5.6, prevPosition: 6.4, prevClicks: 120 },
        { query: 'software entwicklung karriere', page: '/karriere', clicks: 112, impressions: 3890, ctr: 0.0288, position: 7.9, prevPosition: 9.2, prevClicks: 84 },
      ],
      pages: [
        { page: '/', clicks: 460, impressions: 5200, ctr: 0.088, position: 2.8, visitors: 420, bounceRate: 0.29, duration: 158, conversions: 42 },
        { page: '/leistungen', clicks: 340, impressions: 8400, ctr: 0.04, position: 4.9, visitors: 310, bounceRate: 0.34, duration: 174, conversions: 36 },
        { page: '/projekte', clicks: 280, impressions: 7900, ctr: 0.035, position: 5.3, visitors: 260, bounceRate: 0.24, duration: 192, conversions: 44 },
        { page: '/ueber-uns', clicks: 190, impressions: 6100, ctr: 0.031, position: 6.4, visitors: 160, bounceRate: 0.38, duration: 142, conversions: 10 },
      ],
      countries: [
        { x: 'DEU', clicks: 1140, impressions: 29800, ctr: 0.0383, position: 7.0 },
        { x: 'AUT', clicks: 135, impressions: 3650, ctr: 0.037, position: 7.6 },
        { x: 'CHE', clicks: 105, impressions: 2950, ctr: 0.0356, position: 8.1 },
      ],
      devices: [
        { x: 'DESKTOP', clicks: 720, impressions: 18400, ctr: 0.0391, position: 6.9 },
        { x: 'MOBILE', clicks: 610, impressions: 16600, ctr: 0.0367, position: 7.4 },
        { x: 'TABLET', clicks: 50, impressions: 1400, ctr: 0.0357, position: 8.0 },
      ],
      indexChecked: 24,
      notIndexed: 0,
      index: [],
    };
  }

  if (path === '/websites/demo/seo') {
    const actedDate = isoDate(new Date(now - 38 * 86_400_000));
    return {
      connected: true,
      configured: true,
      property: 'sc-domain:muster-gmbh.de',
      syncedAt: new Date(now - 4 * 3600_000).toISOString(),
      dataUntil: isoDate(new Date(now - 2 * 86_400_000)),
      inspectedAt: new Date(now - 2 * 86_400_000).toISOString(),
      windowDays: 28,
      opportunities: [
        {
          kind: 'nearTop',
          query: 'prozessautomatisierung agentur',
          page: '/projekte',
          position: 4.8,
          impressions: 5400,
          clicks: 210,
          ctr: 0.0389,
          targetCtr: 0.11,
          gain: 380,
          convRate: 0.16,
          extraConversions: 61,
        },
        {
          kind: 'snippet',
          query: 'software entwicklung karriere',
          page: '/karriere',
          position: 7.9,
          impressions: 3890,
          clicks: 112,
          ctr: 0.0288,
          expectedCtr: 0.042,
          gain: 52,
        },
      ],
      rises: [
        { query: 'it beratung mittelstand', into: 5, position: 3.4, prevPosition: 5.2, clicks: 265, prevClicks: 175 },
      ],
      history: [
        {
          id: 1,
          status: 'done',
          kind: 'nearTop',
          query: 'it beratung mittelstand',
          page: '/leistungen',
          note: 'Titel, H1 und Leistungsübersicht überarbeitet',
          actedDate,
          createdAt: new Date(now - 38 * 86_400_000).toISOString(),
          phase: 'complete',
          daysMeasured: 28,
          before: { days: 28, clicks: 175, rawClicks: 175, impressions: 3920, ctr: 0.0446, position: 5.2 },
          after: { days: 28, clicks: 265, rawClicks: 265, impressions: 4850, ctr: 0.0546, position: 3.4 },
          current: { days: 28, clicks: 265, rawClicks: 265, impressions: 4850, ctr: 0.0546, position: 3.4 },
          deltaClicks: 90,
        },
      ],
    };
  }

  if (path === '/websites/demo/bing') {
    const days = daysBetween(startAt, Math.min(endAt, now - 86_400_000));
    const series = days.map((date, i) => ({
      date,
      clicks: wave(i, 14, 5),
      impressions: wave(i, 390, 95),
      position: 5.4,
    }));
    const crawlSeries = days.slice(-14).map((date, i) => ({
      date,
      crawledPages: 42 + (i % 7),
      crawlErrors: 0,
      inIndex: 68,
      inLinks: 184,
      blockedByRobots: 2,
      code2xx: 42 + (i % 7),
      code3xx: 3,
      code4xx: 0,
      code5xx: 0,
    }));
    return {
      connected: true,
      configured: true,
      siteUrl: 'https://muster-gmbh.de',
      syncedAt: new Date(now - 3 * 3600_000).toISOString(),
      dataUntil: days[days.length - 1] ?? isoDate(new Date(now - 86_400_000)),
      error: null,
      range: { start: days[0] ?? isoDate(new Date(startAt)), end: days[days.length - 1] ?? isoDate(new Date(endAt)), days: days.length },
      totals: { clicks: 392, impressions: 10920, ctr: 0.0359, position: 5.4 },
      prev: { clicks: 325, impressions: 9410, ctr: 0.0345, position: 6.1 },
      bingVisitors: 245,
      series,
      queries: [
        { query: 'muster gmbh erfahrungen', clicks: 124, impressions: 820, ctr: 0.151, position: 1.4 },
        { query: 'it beratung b2b deutschland', clicks: 86, impressions: 2410, ctr: 0.0357, position: 3.9 },
        { query: 'prozessautomatisierung beratung', clicks: 64, impressions: 1980, ctr: 0.0323, position: 4.7 },
        { query: 'digitalisierung mittelstand partner', clicks: 52, impressions: 2240, ctr: 0.0232, position: 6.3 },
      ],
      pages: [
        { page: '/', clicks: 148, impressions: 2650, ctr: 0.0558, position: 2.9 },
        { page: '/leistungen', clicks: 104, impressions: 3120, ctr: 0.0333, position: 4.5 },
        { page: '/projekte', clicks: 88, impressions: 2890, ctr: 0.0304, position: 5.2 },
        { page: '/karriere', clicks: 52, impressions: 2260, ctr: 0.023, position: 6.8 },
      ],
      crawl: { latest: crawlSeries[crawlSeries.length - 1] ?? null, series: crawlSeries },
      backlinks: {
        total: 184,
        domains: [
          { domain: 'mittelstand-portal.de', count: 48 },
          { domain: 'it-news-dach.de', count: 36 },
          { domain: 'digital-wirtschaft.de', count: 29 },
          { domain: 'branchenguide.de', count: 22 },
          { domain: 'partner-netzwerk.de', count: 18 },
        ],
      },
    };
  }

  if (path === '/websites/demo/report/config') {
    return { modules: null, exclude: [], lang: '', branded: true, cleanName: true, brandColors: true, trendUnit: 'month' };
  }

  if (path === '/websites/demo/report') {
    const start = Number(params?.startAt) || now - 30 * 86_400_000;
    const end = Number(params?.endAt) || now;
    const days = Math.round((end - start) / 86_400_000);
    const step = days <= 45 ? 1 : days <= 200 ? 7 : 30;
    const localDay = (ms: number) => new Date(ms).toLocaleDateString('sv-SE');
    const first = new Date(start);
    const last = new Date(end);
    const months = (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth() + 1;
    const month = (i: number) => new Date(first.getFullYear(), first.getMonth() + i, 1, 12).getTime();
    const bars = Array.from({ length: step === 30 ? months : Math.ceil(days / step) }, (_, i) => ({
      from: localDay(step === 30 ? Math.max(start, month(i)) : start + i * step * 86_400_000 + 43_200_000),
      to: localDay(Math.min(end, step === 30 ? month(i + 1) - 86_400_000 : start + (i + 1) * step * 86_400_000 - 43_200_000)),
      visitors: wave(i, 375 * step, 95 * step),
    }));
    return {
      website: { id: 'demo', name: 'Muster GmbH', domain: 'muster-gmbh.de' },
      stats: { pageviews: 26420, visitors: 11240, visits: 13480, bounces: 4410, totaltime: 2102880 },
      compareStats: { pageviews: 22890, visitors: 9680, visits: 11720, bounces: 4210, totaltime: 1758000 },
      buckets: { unit: step === 1 ? 'day' : step === 7 ? 'week' : 'month', rows: bars },
      sources: [
        { channel: 'organicSearch', x: 'google.com', y: 4820, prev: 4020 },
        { channel: 'organicSearch', x: 'bing.com', y: 1000, prev: 820 },
        { channel: 'organicSocial', x: 'linkedin.com', y: 790, prev: 710 },
        { channel: 'llm', x: 'chatgpt.com', y: 360, prev: 210 },
        { channel: 'llm', x: 'perplexity.ai', y: 130, prev: 70 },
        { channel: 'organicSocial', x: 'xing.com', y: 100, prev: 100 },
      ],
      lists: {
        path: [
          { x: '/', y: 7420, prev: 6510 },
          { x: '/leistungen', y: 3890, prev: 3210 },
          { x: '/projekte', y: 2940, prev: 2410 },
          { x: '/ueber-uns', y: 2180, prev: 1960 },
          { x: '/karriere', y: 1640, prev: 1320 },
        ],
        entry: [
          { x: '/', y: 5620, prev: 4980 },
          { x: '/leistungen', y: 2120, prev: 1680 },
          { x: '/projekte', y: 1840, prev: 1520 },
        ],
        channel: [
          { x: 'organicSearch', y: 5820, prev: 4840 },
          { x: 'direct', y: 2980, prev: 2740 },
          { x: 'organicSocial', y: 890, prev: 810 },
          { x: 'email', y: 760, prev: 620 },
          { x: 'llm', y: 490, prev: 280 },
        ],
        referrer: [
          { x: 'google.com', y: 4820, prev: 4020 },
          { x: 'bing.com', y: 1000, prev: 820 },
          { x: 'linkedin.com', y: 790, prev: 710 },
          { x: 'chatgpt.com', y: 360, prev: 210 },
        ],
        country: [
          { x: 'DE', y: 9020, prev: 7780 },
          { x: 'AT', y: 980, prev: 850 },
          { x: 'CH', y: 740, prev: 640 },
        ],
        device: [
          { x: 'desktop', y: 5410, prev: 4610 },
          { x: 'mobile', y: 4640, prev: 4060 },
          { x: 'laptop', y: 890, prev: 760 },
        ],
        event: [
          { x: 'brochure-download', y: 1540, prev: 1280 },
          { x: 'contact-submit', y: 590, prev: 460 },
          { x: 'call-click', y: 380, prev: 310 },
        ],
      },
      conversions: {
        visitors: 11240,
        converted: 1124,
        prevVisitors: 9680,
        prevConverted: 871,
        goals: [
          { name: 'Kontaktformular', type: 'event', value: 'contact-submit', converted: 590, prev: 460 },
          { name: 'Anfrage bestätigt', type: 'path', value: '/danke', converted: 392, prev: 318 },
          { name: 'Broschüre heruntergeladen', type: 'event', value: 'brochure-download', converted: 248, prev: 204 },
        ],
        channels: [
          { x: 'organicSearch', visitors: 5820, converted: 640, prev: 488 },
          { x: 'direct', visitors: 2980, converted: 268, prev: 222 },
          { x: 'email', visitors: 760, converted: 114, prev: 96 },
          { x: 'llm', visitors: 490, converted: 54, prev: 24 },
          { x: 'organicSocial', visitors: 890, converted: 48, prev: 41 },
        ],
      },
      search: {
        hasData: true,
        current: { clicks: 1380, impressions: 36400, ctr: 0.0379, position: 7.2 },
        previous: { clicks: 1140, impressions: 31900, ctr: 0.0357, position: 8.1 },
        queries: [
          { query: 'muster gmbh', clicks: 410, impressions: 1620, position: 1.2, prevClicks: 380, prevImpressions: 1510, prevPosition: 1.3, page: '/', brand: true },
          { query: 'it beratung mittelstand', clicks: 265, impressions: 4850, position: 3.4, prevClicks: 175, prevImpressions: 4100, prevPosition: 5.2, page: '/leistungen', brand: false },
          { query: 'prozessautomatisierung agentur', clicks: 210, impressions: 5400, position: 4.8, prevClicks: 155, prevImpressions: 4720, prevPosition: 6.1, page: '/projekte', brand: false },
        ],
        completedActions: 1,
        dataUntil: isoDate(new Date(now - 2 * 86_400_000)),
        effectiveEnd: isoDate(new Date(now - 2 * 86_400_000)),
        compareEffectiveEnd: isoDate(new Date(now - 33 * 86_400_000)),
      },
      uptime: {
        current: { monitored: true, availability: 99.97, incidents: 1, downtimeMs: 180_000, maintenance: 1 },
        previous: { monitored: true, availability: 100, incidents: 0, downtimeMs: 0, maintenance: 0 },
      },
      trend: demoTrend(params?.trendUnit === 'week' ? 'week' : 'month', end),
      bots: {
        all: 14620,
        real: 11240,
        prevAll: 12310,
        prevReal: 9680,
        buckets: {
          unit: step === 1 ? 'day' : step === 7 ? 'week' : 'month',
          rows: bars.map((b, i) => ({ ...b, visitors: b.visitors + wave(i, 110 * step, 30 * step), real: b.visitors })),
        },
        countries: [
          { x: 'US', y: 1420 },
          { x: 'SG', y: 640 },
          { x: 'CN', y: 510 },
          { x: 'NL', y: 380 },
          { x: 'DE', y: 210 },
        ],
        excluded: true,
      },
      times: {
        // Office hours, with a smaller evening peak.
        grid: Array.from({ length: 7 }, (_, d) =>
          Array.from({ length: 24 }, (_, h) =>
            Math.round((d > 4 ? 0.45 : 1 - d * 0.04) * (120 * Math.exp(-((h - 11) ** 2) / 14) + 70 * Math.exp(-((h - 19) ** 2) / 6) + 3)),
          ),
        ),
        days: [4, 4, 4, 4, 4, 4, 4],
      },
      places: {
        known: 9320,
        visitors: 10740,
        count: 214,
        rows: [
          { x: 'Berlin', country: 'DE', y: 1420, prev: 1190 },
          { x: 'Hamburg', country: 'DE', y: 1130, prev: 1010 },
          { x: 'Munich', country: 'DE', y: 980, prev: 870 },
          { x: 'Cologne', country: 'DE', y: 640, prev: 590 },
          { x: 'Vienna', country: 'AT', y: 520, prev: 430 },
          { x: 'Zurich', country: 'CH', y: 390, prev: 350 },
          { x: 'Leipzig', country: 'DE', y: 310, prev: 280 },
          { x: 'Hanover', country: 'DE', y: 270, prev: 260 },
        ],
      },
      declaredBots: false,
      contact: { email: 'kontakt@example.com', name: '', company: '', website: 'www.example.com' },
    };
  }

  return null;
}

/** Twelve whole weeks or months up to the end of the report. */
function demoTrend(unit: 'month' | 'week', end: number) {
  const last = new Date(end);
  const [y, m, d] = [last.getFullYear(), last.getMonth(), last.getDate()];
  const monday = d - ((last.getDay() + 6) % 7);
  const iso = (x: Date) => x.toLocaleDateString('sv-SE');
  const size = unit === 'month' ? 1 : 0.24;
  const rows = Array.from({ length: 12 }, (_, i) => {
    const back = 11 - i;
    const visitors = Math.round((7600 + i * 330 + (i % 3) * 420) * size);
    return {
      from: iso(unit === 'month' ? new Date(y, m - back, 1) : new Date(y, m, monday - back * 7)),
      to: iso(unit === 'month' ? new Date(y, m - back + 1, 0) : new Date(y, m, monday - back * 7 + 6)),
      visitors,
      visits: Math.round(visitors * 1.2),
      pageviews: Math.round(visitors * 2.35),
      clicks: Math.round(visitors * 0.12),
    };
  });
  return { unit, rows };
}
