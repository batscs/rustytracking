import { buckets, type Unit } from './dates';
import { SHARE_PAGES } from './pages/Sharing';

type Params = Record<string, string | number | boolean | undefined | null>;

const DEMO_PAGES = SHARE_PAGES.map(([k]) => k);

function numParam(params: Params | undefined, k: string, fallback: number): number {
  const v = Number(params?.[k]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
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
    { x: '/sortiment/espresso', y: 920 },
    { x: '/probierpaket', y: 690 },
    { x: '/sortiment/filterkaffee', y: 540 },
    { x: '/abo', y: 410 },
    { x: '/zubereitung', y: 315 },
    { x: '/ueber-uns', y: 245 },
    { x: '/kontakt', y: 180 },
    { x: '/danke', y: 96 },
  ],
  fullPath: [
    { x: '/?utm_source=newsletter', y: 340 },
    { x: '/probierpaket', y: 690 },
    { x: '/sortiment/espresso', y: 920 },
    { x: '/sortiment/filterkaffee', y: 540 },
    { x: '/abo', y: 410 },
  ],
  title: [
    { x: 'Nordlicht Kaffee – Spezialitätenrösterei Hamburg', y: 1840 },
    { x: 'Espresso Bohnen – Nordlicht Kaffee', y: 920 },
    { x: 'Kaffee Probierpaket – Nordlicht Kaffee', y: 690 },
    { x: 'Filterkaffee – Nordlicht Kaffee', y: 540 },
    { x: 'Kaffee-Abo – Nordlicht Kaffee', y: 410 },
  ],
  entry: [
    { x: '/', y: 1420 },
    { x: '/probierpaket', y: 490 },
    { x: '/sortiment/espresso', y: 430 },
    { x: '/zubereitung', y: 260 },
    { x: '/abo', y: 180 },
  ],
  exit: [
    { x: '/danke', y: 96 },
    { x: '/probierpaket', y: 620 },
    { x: '/', y: 580 },
    { x: '/sortiment/espresso', y: 410 },
    { x: '/kontakt', y: 155 },
  ],
  referrer: [
    { x: 'google.com', y: 1210 },
    { x: 'bing.com', y: 245 },
    { x: 'instagram.com', y: 190 },
    { x: 'chatgpt.com', y: 92 },
    { x: 'kaffee-netz.de', y: 68 },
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
    { x: 'newsletter', y: 185 },
    { x: 'instagram', y: 112 },
    { x: 'google', y: 84 },
  ],
  utmMedium: [
    { x: 'email', y: 185 },
    { x: 'social', y: 112 },
    { x: 'cpc', y: 84 },
  ],
  utmCampaign: [
    { x: 'winter-roestung', y: 195 },
    { x: 'probierpaket-2026', y: 142 },
  ],
  utmTerm: [
    { x: 'espresso bohnen kaufen', y: 52 },
    { x: 'filterkaffee probierpaket', y: 32 },
  ],
  browser: [
    { x: 'chrome', y: 1120 },
    { x: 'safari', y: 890 },
    { x: 'firefox', y: 410 },
    { x: 'edge', y: 265 },
    { x: 'ios', y: 161 },
  ],
  os: [
    { x: 'iOS', y: 840 },
    { x: 'Windows 10', y: 720 },
    { x: 'Mac OS', y: 650 },
    { x: 'Android OS', y: 485 },
    { x: 'Linux', y: 151 },
  ],
  device: [
    { x: 'mobile', y: 1325 },
    { x: 'desktop', y: 1210 },
    { x: 'laptop', y: 230 },
    { x: 'tablet', y: 81 },
  ],
  screen: [
    { x: '390x844', y: 610 },
    { x: '1920x1080', y: 540 },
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
    { x: 'DE-HH', y: 690 },
    { x: 'DE-BY', y: 410 },
    { x: 'DE-NW', y: 380 },
    { x: 'DE-BE', y: 310 },
    { x: 'DE-BW', y: 240 },
  ],
  city: [
    { x: 'Hamburg', y: 660 },
    { x: 'München', y: 310 },
    { x: 'Berlin', y: 295 },
    { x: 'Köln', y: 215 },
    { x: 'Wien', y: 145 },
    { x: 'Zürich', y: 120 },
  ],
  event: [
    { x: 'cart-add', y: 412 },
    { x: 'probierpaket-order', y: 148 },
    { x: 'newsletter-signup', y: 94 },
    { x: 'contact-submit', y: 62 },
  ],
  hostname: [{ x: 'nordlicht-kaffee.de', y: 2846 }],
  tag: [
    { x: 'hero-v2', y: 1420 },
    { x: 'hero-v1', y: 1310 },
  ],
};

function demoSessions(now: number) {
  return [
    {
      id: 'demo-s1-a8f4c12e',
      websiteId: 'demo',
      browser: 'safari',
      os: 'iOS',
      device: 'mobile',
      screen: '390x844',
      language: 'de-DE',
      country: 'DE',
      region: 'DE-HH',
      city: 'Hamburg',
      distinctId: null,
      firstAt: new Date(now - 2 * 3600_000).toISOString(),
      lastAt: new Date(now - 18 * 60_000).toISOString(),
      createdAt: new Date(now - 18 * 60_000).toISOString(),
      visits: 2,
      views: 6,
      events: 2,
      totaltime: 340,
      referrerDomain: 'google.com',
    },
    {
      id: 'demo-s2-7b91e20a',
      websiteId: 'demo',
      browser: 'chrome',
      os: 'Windows 10',
      device: 'desktop',
      screen: '1920x1080',
      language: 'de-DE',
      country: 'DE',
      region: 'DE-BY',
      city: 'München',
      distinctId: null,
      firstAt: new Date(now - 5 * 3600_000).toISOString(),
      lastAt: new Date(now - 45 * 60_000).toISOString(),
      createdAt: new Date(now - 45 * 60_000).toISOString(),
      visits: 1,
      views: 4,
      events: 1,
      totaltime: 215,
      referrerDomain: 'bing.com',
    },
    {
      id: 'demo-s3-44c0d981',
      websiteId: 'demo',
      browser: 'firefox',
      os: 'Mac OS',
      device: 'laptop',
      screen: '1440x900',
      language: 'de-AT',
      country: 'AT',
      region: 'AT-9',
      city: 'Wien',
      distinctId: null,
      firstAt: new Date(now - 14 * 3600_000).toISOString(),
      lastAt: new Date(now - 9 * 3600_000).toISOString(),
      createdAt: new Date(now - 9 * 3600_000).toISOString(),
      visits: 1,
      views: 5,
      events: 1,
      totaltime: 280,
      referrerDomain: 'chatgpt.com',
    },
    {
      id: 'demo-s4-19e7b53f',
      websiteId: 'demo',
      browser: 'chrome',
      os: 'Android OS',
      device: 'mobile',
      screen: '412x915',
      language: 'de-CH',
      country: 'CH',
      region: 'CH-ZH',
      city: 'Zürich',
      distinctId: null,
      firstAt: new Date(now - 28 * 3600_000).toISOString(),
      lastAt: new Date(now - 22 * 3600_000).toISOString(),
      createdAt: new Date(now - 22 * 3600_000).toISOString(),
      visits: 3,
      views: 9,
      events: 3,
      totaltime: 510,
      referrerDomain: 'instagram.com',
    },
  ];
}

export function isDemoRequest(path: string, shareToken: string | null): boolean {
  return (
    path === '/share/demo' ||
    shareToken === 'demo' ||
    path.startsWith('/websites/demo') ||
    path.startsWith('/realtime/demo')
  );
}

export function handleDemoApi(path: string, params?: Params): any {
  const now = Date.now();
  const startAt = numParam(params, 'startAt', now - 7 * 86_400_000);
  const endAt = numParam(params, 'endAt', now);
  const unit = ((params?.unit as Unit) || 'day') as Unit;

  if (path === '/share/demo') {
    return { websiteId: 'demo', token: 'demo', theme: 'dark', lang: null };
  }

  if (path === '/websites/demo') {
    return {
      id: 'demo',
      name: 'Nordlicht Kaffee',
      domain: 'nordlicht-kaffee.de',
      createdAt: new Date(now - 365 * 86_400_000).toISOString(),
      uptimeOn: true,
      speedOn: true,
      searchOn: true,
      bingOn: true,
      sharePages: DEMO_PAGES,
      shareTheme: 'dark',
      shareLang: null,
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
    const rows = [
      { id: '901', sessionId: 'demo-s1-a8f4c12e', createdAt: new Date(now - 18 * 60_000).toISOString(), urlPath: '/probierpaket', eventType: 2, eventName: 'probierpaket-order', country: 'DE', city: 'Hamburg', hasData: true },
      { id: '902', sessionId: 'demo-s1-a8f4c12e', createdAt: new Date(now - 21 * 60_000).toISOString(), urlPath: '/probierpaket', eventType: 1, eventName: null, country: 'DE', city: 'Hamburg', hasData: false },
      { id: '903', sessionId: 'demo-s2-7b91e20a', createdAt: new Date(now - 45 * 60_000).toISOString(), urlPath: '/sortiment/espresso', eventType: 2, eventName: 'cart-add', country: 'DE', city: 'München', hasData: true },
      { id: '904', sessionId: 'demo-s2-7b91e20a', createdAt: new Date(now - 49 * 60_000).toISOString(), urlPath: '/sortiment/espresso', eventType: 1, eventName: null, country: 'DE', city: 'München', hasData: false },
      { id: '905', sessionId: 'demo-s3-44c0d981', createdAt: new Date(now - 9 * 3600_000).toISOString(), urlPath: '/abo', eventType: 2, eventName: 'newsletter-signup', country: 'AT', city: 'Wien', hasData: false },
      { id: '906', sessionId: 'demo-s4-19e7b53f', createdAt: new Date(now - 22 * 3600_000).toISOString(), urlPath: '/kontakt', eventType: 2, eventName: 'contact-submit', country: 'CH', city: 'Zürich', hasData: true },
    ];
    return { data: rows, count: rows.length, page: 1, pageSize: 30 };
  }

  if (path === '/websites/demo/events/series') {
    const labels = buckets(startAt, endAt, unit);
    const names = ['cart-add', 'probierpaket-order', 'newsletter-signup', 'contact-submit'];
    const out: { x: string; t: string; y: number }[] = [];
    labels.forEach((t, i) => {
      names.forEach((x, j) => {
        out.push({ x, t, y: wave(i + j * 2, 18 - j * 3, 7) });
      });
    });
    return out;
  }

  if (path === '/websites/demo/events/stats') {
    return { data: { events: 716, uniqueEvents: 4, visitors: 540, visits: 618 } };
  }

  if (path === '/websites/demo/event-data/properties') {
    return [
      { eventName: 'cart-add', propertyName: 'product', total: 412 },
      { eventName: 'cart-add', propertyName: 'roast', total: 412 },
      { eventName: 'probierpaket-order', propertyName: 'grind', total: 148 },
      { eventName: 'contact-submit', propertyName: 'topic', total: 62 },
    ];
  }

  if (path === '/websites/demo/event-data/values') {
    const prop = String(params?.propertyName || 'product');
    if (prop === 'roast') {
      return [
        { value: 'Espresso dunkel', total: 218 },
        { value: 'Filter hell', total: 134 },
        { value: 'Omniroast', total: 60 },
      ];
    }
    if (prop === 'grind') {
      return [
        { value: 'Ganze Bohne', total: 112 },
        { value: 'Siebträger fein', total: 24 },
        { value: 'Filter mittel', total: 12 },
      ];
    }
    if (prop === 'topic') {
      return [
        { value: 'Büro-Kaffee Abo', total: 34 },
        { value: 'Gastronomie', total: 19 },
        { value: 'Bestellung', total: 9 },
      ];
    }
    return [
      { value: 'Hafencity Espresso 500g', total: 176 },
      { value: 'Elbe Filterkaffee 250g', total: 128 },
      { value: 'Probierpaket 4x250g', total: 108 },
    ];
  }

  if (path.startsWith('/websites/demo/event-data/')) {
    return [
      { dataKey: 'product', stringValue: 'Probierpaket 4x250g' },
      { dataKey: 'grind', stringValue: 'Ganze Bohne' },
    ];
  }

  if (path === '/websites/demo/goals') {
    return [
      { id: 'g1', name: 'Probierpaket bestellt', type: 'event', value: 'probierpaket-order' },
      { id: 'g2', name: 'Kontaktformular', type: 'event', value: 'contact-submit' },
      { id: 'g3', name: 'Bestellbestätigung', type: 'path', value: '/danke' },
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
        { x: 'instagram.com', visitors: 190, converted: 11 },
        { x: 'chatgpt.com', visitors: 92, converted: 10 },
      ],
      entry: [
        { x: '/probierpaket', visitors: 490, converted: 98 },
        { x: '/sortiment/espresso', visitors: 430, converted: 62 },
        { x: '/', visitors: 1420, converted: 94 },
        { x: '/abo', visitors: 180, converted: 28 },
      ],
    };
    return {
      visitors: 2846,
      converted: 282,
      comparison: { visitors: 2490, converted: 224 },
      goals: [
        { id: 'g1', name: 'Probierpaket bestellt', type: 'event', value: 'probierpaket-order', converted: 148, prev: 118 },
        { id: 'g3', name: 'Bestellbestätigung', type: 'path', value: '/danke', converted: 96, prev: 78 },
        { id: 'g2', name: 'Kontaktformular', type: 'event', value: 'contact-submit', converted: 62, prev: 49 },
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
        { id: '1:p:/sortiment/espresso', step: 1, kind: 'page', name: '/sortiment/espresso', count: 520 },
        { id: '1:p:/probierpaket', step: 1, kind: 'page', name: '/probierpaket', count: 490 },
        { id: '1:p:/abo', step: 1, kind: 'page', name: '/abo', count: 220 },
        { id: '2:e:cart-add', step: 2, kind: 'event', name: 'cart-add', count: 412 },
        { id: '2:p:/zubereitung', step: 2, kind: 'page', name: '/zubereitung', count: 180 },
        { id: '3:e:probierpaket-order', step: 3, kind: 'event', name: 'probierpaket-order', count: 148 },
        { id: '3:p:/danke', step: 3, kind: 'page', name: '/danke', count: 96 },
      ],
      links: [
        { source: '0:p:/', target: '1:p:/sortiment/espresso', value: 520 },
        { source: '0:p:/', target: '1:p:/probierpaket', value: 490 },
        { source: '0:p:/', target: '1:p:/abo', value: 220 },
        { source: '1:p:/sortiment/espresso', target: '2:e:cart-add', value: 230 },
        { source: '1:p:/probierpaket', target: '2:e:cart-add', value: 182 },
        { source: '1:p:/sortiment/espresso', target: '2:p:/zubereitung', value: 180 },
        { source: '2:e:cart-add', target: '3:e:probierpaket-order', value: 148 },
        { source: '2:e:cart-add', target: '3:p:/danke', value: 96 },
      ],
    };
  }

  if (path === '/websites/demo/sessions/weekly') {
    const grid: number[][] = [];
    for (let d = 0; d < 7; d++) {
      const row: number[] = [];
      for (let h = 0; h < 24; h++) {
        const dayBoost = d >= 1 && d <= 5 ? 1.25 : 0.85;
        const hourBoost = h >= 8 && h <= 21 ? (h >= 10 && h <= 14 ? 18 : 11) : 2;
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
      events: { value: 716 },
    };
  }

  if (path === '/websites/demo/sessions') {
    const list = demoSessions(now);
    return { data: list, count: list.length, page: 1, pageSize: 25, privacy: false };
  }

  if (path.startsWith('/websites/demo/sessions/')) {
    const rest = path.slice('/websites/demo/sessions/'.length);
    const [sid, sub] = rest.split('/');
    const found = demoSessions(now).find(s => s.id === sid) ?? demoSessions(now)[0];
    if (sub === 'activity') {
      return [
        { createdAt: new Date(now - 18 * 60_000).toISOString(), urlPath: '/probierpaket', urlQuery: null, referrerDomain: null, eventId: '901', eventType: 2, eventName: 'probierpaket-order', visitId: 'v1', hostname: 'nordlicht-kaffee.de', pageTitle: 'Probierpaket', hasData: true },
        { createdAt: new Date(now - 21 * 60_000).toISOString(), urlPath: '/probierpaket', urlQuery: null, referrerDomain: null, eventId: '902', eventType: 1, eventName: null, visitId: 'v1', hostname: 'nordlicht-kaffee.de', pageTitle: 'Kaffee Probierpaket', hasData: false },
        { createdAt: new Date(now - 24 * 60_000).toISOString(), urlPath: '/', urlQuery: null, referrerDomain: 'google.com', eventId: '903', eventType: 1, eventName: null, visitId: 'v1', hostname: 'nordlicht-kaffee.de', pageTitle: 'Nordlicht Kaffee', hasData: false },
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
        { __type: 'pageview', sessionId: 'demo-s1-a8f4c12e', eventName: null, createdAt: new Date(now - 40_000).toISOString(), browser: 'safari', os: 'iOS', device: 'mobile', country: 'DE', urlPath: '/probierpaket', referrerDomain: 'google.com' },
        { __type: 'event', sessionId: 'demo-s1-a8f4c12e', eventName: 'cart-add', createdAt: new Date(now - 95_000).toISOString(), browser: 'safari', os: 'iOS', device: 'mobile', country: 'DE', urlPath: '/sortiment/espresso', referrerDomain: null },
        { __type: 'session', sessionId: 'demo-s2-7b91e20a', eventName: null, createdAt: new Date(now - 140_000).toISOString(), browser: 'chrome', os: 'Windows 10', device: 'desktop', country: 'DE', urlPath: '/', referrerDomain: 'bing.com' },
        { __type: 'pageview', sessionId: 'demo-s3-44c0d981', eventName: null, createdAt: new Date(now - 220_000).toISOString(), browser: 'firefox', os: 'Mac OS', device: 'laptop', country: 'AT', urlPath: '/abo', referrerDomain: 'chatgpt.com' },
      ],
      urls: { '/probierpaket': 28, '/sortiment/espresso': 22, '/': 19, '/abo': 15 },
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
      url: 'https://nordlicht-kaffee.de',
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
      property: 'sc-domain:nordlicht-kaffee.de',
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
      actions: [{ id: 1, date: days[Math.floor(days.length / 2)] ?? isoDate(new Date(now - 10 * 86_400_000)), kind: 'nearTop', label: 'espresso bohnen hamburg' }],
      queries: [
        { query: 'nordlicht kaffee', page: '/', clicks: 410, impressions: 1620, ctr: 0.253, position: 1.2, prevPosition: 1.3, prevClicks: 380 },
        { query: 'espresso bohnen hamburg', page: '/sortiment/espresso', clicks: 265, impressions: 4850, ctr: 0.0546, position: 3.4, prevPosition: 5.2, prevClicks: 175 },
        { query: 'kaffee probierpaket online', page: '/probierpaket', clicks: 210, impressions: 5400, ctr: 0.0389, position: 4.8, prevPosition: 6.1, prevClicks: 155 },
        { query: 'filterkaffee fruchtig', page: '/sortiment/filterkaffee', clicks: 145, impressions: 4120, ctr: 0.0352, position: 5.6, prevPosition: 6.4, prevClicks: 120 },
        { query: 'kaffee abo deutschland', page: '/abo', clicks: 112, impressions: 3890, ctr: 0.0288, position: 7.9, prevPosition: 9.2, prevClicks: 84 },
      ],
      pages: [
        { page: '/', clicks: 460, impressions: 5200, ctr: 0.088, position: 2.8, visitors: 420, bounceRate: 0.29, duration: 158, conversions: 42 },
        { page: '/sortiment/espresso', clicks: 340, impressions: 8400, ctr: 0.04, position: 4.9, visitors: 310, bounceRate: 0.34, duration: 174, conversions: 36 },
        { page: '/probierpaket', clicks: 280, impressions: 7900, ctr: 0.035, position: 5.3, visitors: 260, bounceRate: 0.24, duration: 192, conversions: 44 },
        { page: '/sortiment/filterkaffee', clicks: 190, impressions: 6100, ctr: 0.031, position: 6.4, visitors: 160, bounceRate: 0.38, duration: 142, conversions: 10 },
      ],
      countries: [
        { x: 'DEU', clicks: 1140, impressions: 29800, ctr: 0.0383, position: 7.0 },
        { x: 'AUT', clicks: 135, impressions: 3650, ctr: 0.037, position: 7.6 },
        { x: 'CHE', clicks: 105, impressions: 2950, ctr: 0.0356, position: 8.1 },
      ],
      devices: [
        { x: 'MOBILE', clicks: 790, impressions: 21400, ctr: 0.0369, position: 7.3 },
        { x: 'DESKTOP', clicks: 540, impressions: 13600, ctr: 0.0397, position: 6.9 },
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
      property: 'sc-domain:nordlicht-kaffee.de',
      syncedAt: new Date(now - 4 * 3600_000).toISOString(),
      dataUntil: isoDate(new Date(now - 2 * 86_400_000)),
      inspectedAt: new Date(now - 2 * 86_400_000).toISOString(),
      windowDays: 28,
      opportunities: [
        {
          kind: 'nearTop',
          query: 'kaffee probierpaket online',
          page: '/probierpaket',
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
          query: 'kaffee abo deutschland',
          page: '/abo',
          position: 7.9,
          impressions: 3890,
          clicks: 112,
          ctr: 0.0288,
          expectedCtr: 0.042,
          gain: 52,
        },
      ],
      rises: [
        { query: 'espresso bohnen hamburg', into: 5, position: 3.4, prevPosition: 5.2, clicks: 265, prevClicks: 175 },
      ],
      history: [
        {
          id: 1,
          status: 'done',
          kind: 'nearTop',
          query: 'espresso bohnen hamburg',
          page: '/sortiment/espresso',
          note: 'Titel, H1 und Röstprofil-Tabelle ergänzt',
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
      siteUrl: 'https://nordlicht-kaffee.de',
      syncedAt: new Date(now - 3 * 3600_000).toISOString(),
      dataUntil: days[days.length - 1] ?? isoDate(new Date(now - 86_400_000)),
      error: null,
      range: { start: days[0] ?? isoDate(new Date(startAt)), end: days[days.length - 1] ?? isoDate(new Date(endAt)), days: days.length },
      totals: { clicks: 392, impressions: 10920, ctr: 0.0359, position: 5.4 },
      prev: { clicks: 325, impressions: 9410, ctr: 0.0345, position: 6.1 },
      bingVisitors: 245,
      series,
      queries: [
        { query: 'nordlicht kaffee hamburg', clicks: 124, impressions: 820, ctr: 0.151, position: 1.4 },
        { query: 'spezialitätenkaffee rösterei norddeutschland', clicks: 86, impressions: 2410, ctr: 0.0357, position: 3.9 },
        { query: 'espresso probierpaket büro', clicks: 64, impressions: 1980, ctr: 0.0323, position: 4.7 },
        { query: 'kaffeebohnen nachhaltig kaufen', clicks: 52, impressions: 2240, ctr: 0.0232, position: 6.3 },
      ],
      pages: [
        { page: '/', clicks: 148, impressions: 2650, ctr: 0.0558, position: 2.9 },
        { page: '/probierpaket', clicks: 104, impressions: 3120, ctr: 0.0333, position: 4.5 },
        { page: '/sortiment/espresso', clicks: 88, impressions: 2890, ctr: 0.0304, position: 5.2 },
        { page: '/abo', clicks: 52, impressions: 2260, ctr: 0.023, position: 6.8 },
      ],
      crawl: { latest: crawlSeries[crawlSeries.length - 1] ?? null, series: crawlSeries },
      backlinks: {
        total: 184,
        domains: [
          { domain: 'kaffee-netz.de', count: 48 },
          { domain: 'hamburg-magazin.de', count: 36 },
          { domain: 'roesterei-guide.de', count: 29 },
          { domain: 'fairtrade-blog.de', count: 22 },
          { domain: 'genuss-nord.de', count: 18 },
        ],
      },
    };
  }

  if (path === '/websites/demo/report') {
    const startDate = String(params?.startDate || isoDate(new Date(now - 30 * 86_400_000)));
    const endDate = String(params?.endDate || isoDate(new Date(now - 86_400_000)));
    const cStart = String(params?.compareStartDate || isoDate(new Date(now - 61 * 86_400_000)));
    const cEnd = String(params?.compareEndDate || isoDate(new Date(now - 31 * 86_400_000)));
    const curDays = daysBetween(new Date(`${startDate}T12:00:00Z`).getTime(), new Date(`${endDate}T12:00:00Z`).getTime());
    const prevDays = daysBetween(new Date(`${cStart}T12:00:00Z`).getTime(), new Date(`${cEnd}T12:00:00Z`).getTime());
    return {
      website: { id: 'demo', name: 'Nordlicht Kaffee', domain: 'nordlicht-kaffee.de' },
      stats: { pageviews: 26420, visitors: 11240, visits: 13480, bounces: 4410, totaltime: 2102880 },
      compareStats: { pageviews: 22890, visitors: 9680, visits: 11720, bounces: 4210, totaltime: 1758000 },
      daily: curDays.map((date, i) => ({ date, visitors: wave(i, 375, 95), views: wave(i, 880, 220) })),
      compareDaily: prevDays.map((date, i) => ({ date, visitors: wave(i + 2, 320, 82), views: wave(i + 2, 760, 190) })),
      lists: {
        path: [
          { x: '/', y: 7420, prev: 6510 },
          { x: '/sortiment/espresso', y: 3890, prev: 3210 },
          { x: '/probierpaket', y: 2940, prev: 2410 },
          { x: '/sortiment/filterkaffee', y: 2180, prev: 1960 },
          { x: '/abo', y: 1640, prev: 1320 },
        ],
        entry: [
          { x: '/', y: 5620, prev: 4980 },
          { x: '/probierpaket', y: 2120, prev: 1680 },
          { x: '/sortiment/espresso', y: 1840, prev: 1520 },
        ],
        channel: [
          { x: 'organicSearch', y: 5820, prev: 4840 },
          { x: 'direct', y: 2980, prev: 2740 },
          { x: 'organicSocial', y: 890, prev: 810 },
          { x: 'email', y: 760, prev: 620 },
          { x: 'ai', y: 490, prev: 280 },
        ],
        referrer: [
          { x: 'google.com', y: 4820, prev: 4020 },
          { x: 'bing.com', y: 1000, prev: 820 },
          { x: 'instagram.com', y: 790, prev: 710 },
          { x: 'chatgpt.com', y: 360, prev: 210 },
        ],
        country: [
          { x: 'DE', y: 9020, prev: 7780 },
          { x: 'AT', y: 980, prev: 850 },
          { x: 'CH', y: 740, prev: 640 },
        ],
        device: [
          { x: 'mobile', y: 5240, prev: 4510 },
          { x: 'desktop', y: 4810, prev: 4160 },
          { x: 'laptop', y: 890, prev: 760 },
        ],
        event: [
          { x: 'cart-add', y: 1640, prev: 1380 },
          { x: 'probierpaket-order', y: 590, prev: 460 },
          { x: 'newsletter-signup', y: 380, prev: 310 },
        ],
      },
      conversions: {
        visitors: 11240,
        converted: 1124,
        prevVisitors: 9680,
        prevConverted: 871,
        goals: [
          { name: 'Probierpaket bestellt', type: 'event', value: 'probierpaket-order', converted: 590, prev: 460 },
          { name: 'Bestellbestätigung', type: 'path', value: '/danke', converted: 392, prev: 318 },
          { name: 'Kontaktformular', type: 'event', value: 'contact-submit', converted: 248, prev: 204 },
        ],
        channels: [
          { x: 'organicSearch', visitors: 5820, converted: 640 },
          { x: 'email', visitors: 760, converted: 114 },
          { x: 'direct', visitors: 2980, converted: 268 },
          { x: 'ai', visitors: 490, converted: 54 },
        ],
      },
      search: {
        hasData: true,
        current: { clicks: 1380, impressions: 36400, ctr: 0.0379, position: 7.2 },
        previous: { clicks: 1140, impressions: 31900, ctr: 0.0357, position: 8.1 },
        queries: [
          { query: 'nordlicht kaffee', clicks: 410, impressions: 1620, position: 1.2, prevClicks: 380, prevPosition: 1.3 },
          { query: 'espresso bohnen hamburg', clicks: 265, impressions: 4850, position: 3.4, prevClicks: 175, prevPosition: 5.2 },
          { query: 'kaffee probierpaket online', clicks: 210, impressions: 5400, position: 4.8, prevClicks: 155, prevPosition: 6.1 },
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
    };
  }

  return null;
}
