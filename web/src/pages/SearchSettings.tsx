import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { post, useApi } from '../api';
import { CopyField, Loading, Tabs } from '../components/ui';
import { locale, t } from '../i18n';

type SiteMap = {
  id: string;
  name: string;
  domain: string | null;
  property: string | null;
  syncedAt: string | null;
  dataUntil: string | null;
  error: string | null;
  inspectedAt: string | null;
  days: number;
};

type SearchSettingsData = {
  configured: boolean;
  clientEmail: string | null;
  projectId: string | null;
  inspect: boolean;
  running: boolean;
  websites: SiteMap[];
  properties: { url: string; permission: string }[] | null;
  propertiesError: string | null;
};

type Msg = { ok: boolean; text: string } | null;

const bare = (p: string) => p.replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/$/, '').replace(/^www\./, '');

/** The property that matches a website's domain, if any. */
function suggest(domain: string | null, props: { url: string }[]) {
  if (!domain) return null;
  const d = bare(domain.toLowerCase());
  return props.find(p => p.url === `sc-domain:${d}`)?.url ?? props.find(p => bare(p.url.toLowerCase()) === d)?.url ?? null;
}

function SiteRow({ w, props, onSaved }: { w: SiteMap; props: { url: string; permission: string }[]; onSaved: (d: SearchSettingsData) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (property: string) => {
    if (w.property && property !== w.property && !confirm(t('Switch the property? The copied Google data of this website is deleted and fetched again.'))) return;
    setBusy(true);
    setErr('');
    try {
      onSaved(await post<SearchSettingsData>(`/settings/search/websites/${w.id}`, { property }));
    } catch (e) {
      setErr(t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const hint = !w.property ? suggest(w.domain, props) : null;
  const known = !w.property || props.some(p => p.url === w.property);
  let status: React.ReactNode = <span className="muted">–</span>;
  if (w.property) {
    if (w.error) status = <span className="text-danger" title={w.error}>{t('Sync failed')}</span>;
    else if (!w.syncedAt) status = <span className="muted">{t('Waiting for first sync…')}</span>;
    else
      status = (
        <span className="text-ok">
          ✓ {t('{n} days', { n: w.days })}
          {w.dataUntil && <span className="muted"> · {t('until {date}', { date: new Date(`${w.dataUntil}T12:00:00`).toLocaleDateString(locale()) })}</span>}
        </span>
      );
  }
  return (
    <tr>
      <td>
        <b>{w.name}</b>
        <div className="muted small">{w.domain}</div>
      </td>
      <td>
        <select value={w.property ?? ''} disabled={busy} onChange={e => save(e.target.value)}>
          <option value="">{t('– not connected –')}</option>
          {!known && w.property && <option value={w.property}>{w.property} ({t('no access')})</option>}
          {props.map(p => (
            <option key={p.url} value={p.url}>
              {p.url}
            </option>
          ))}
        </select>
        {hint && (
          <button className="link-button small suggest" disabled={busy} onClick={() => save(hint)}>
            {t('Connect with {property}', { property: hint })}
          </button>
        )}
        {err && <div className="error-message small">{err}</div>}
      </td>
      <td className="small">{status}</td>
    </tr>
  );
}

export function SearchSettings() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') === 'bing' ? 'bing' : 'google';
  return (
    <div className="form">
      <Tabs
        tabs={[
          { id: 'google', label: t('Google Search Console') },
          { id: 'bing', label: t('Bing Webmaster Tools') },
        ]}
        value={tab}
        onChange={next => setSp(next === 'google' ? {} : { tab: next }, { replace: true })}
      />
      {tab === 'google' ? <GoogleSettings /> : <BingSettings />}
    </div>
  );
}

function GoogleSettings() {
  const { data: loaded, reload } = useApi<SearchSettingsData>('/settings/search');
  const [data, setData] = useState<SearchSettingsData | null>(null);
  const [paste, setPaste] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => setData(loaded ?? null), [loaded]);
  // While a sync runs, refresh the status now and then.
  useEffect(() => {
    if (!data?.running && !data?.websites.some(w => w.property && !w.syncedAt && !w.error)) return;
    const timer = setInterval(() => reload(true), 8000);
    return () => clearInterval(timer);
  }, [data, reload]);

  if (!data) return <Loading />;

  const send = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      setData(await post<SearchSettingsData>('/settings/search', body));
      setMsg({ ok: true, text: ok });
      setPaste('');
    } catch (e) {
      setMsg({ ok: false, text: t((e as Error).message) });
    } finally {
      setBusy(false);
    }
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    await send({ account: await f.text() }, t('Key saved. The first sync starts in a moment.'));
    if (file.current) file.current.value = '';
  };
  const props = data.properties ?? [];

  return (
    <div className="form search-settings">
      <p className="muted">
        {t('rustytracking copies your Google Search Console numbers every night into its own database: search terms, clicks, positions and the index status of the most visited pages. It only reads; nothing is changed at Google.')}
      </p>

      <h3>{t('1. Service account')}</h3>
      {data.configured ? (
        <>
          <p className="small">
            {t('Signed in as this service account')}
            {data.projectId && <span className="muted"> · {t('project {id}', { id: data.projectId })}</span>}
          </p>
          <CopyField value={data.clientEmail ?? ''} />
          <div className="row gap">
            <button className="button small" disabled={busy} onClick={() => file.current?.click()}>
              {t('Replace key')}
            </button>
            <button
              className="button small"
              disabled={busy}
              onClick={() => confirm(t('Remove the key? The sync stops; copied data stays.')) && send({ account: '' }, t('Key removed.'))}
            >
              {t('Remove key')}
            </button>
          </div>
        </>
      ) : (
        <>
          <ol className="small steps-list">
            <li>{t('In the Google Cloud console, create a project (or pick one) and enable the “Google Search Console API”.')}</li>
            <li>{t('Under IAM → Service accounts, create a service account. It needs no roles.')}</li>
            <li>{t('Open it → Keys → Add key → JSON. Upload the downloaded file here.')}</li>
          </ol>
          <div className="row gap wrap">
            <button className="button primary" disabled={busy} onClick={() => file.current?.click()}>
              {t('Upload key file (.json)')}
            </button>
            <span className="muted small">{t('or paste its content:')}</span>
          </div>
          <textarea className="code" rows={4} value={paste} placeholder='{ "type": "service_account", … }' onChange={e => setPaste(e.target.value)} />
          <div>
            <button className="button" disabled={busy || !paste.trim()} onClick={() => send({ account: paste }, t('Key saved. The first sync starts in a moment.'))}>
              {t('Save key')}
            </button>
          </div>
        </>
      )}
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={e => upload(e.target.files?.[0])} />
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}

      {data.configured && (
        <>
          <h3>{t('2. Give it access in Search Console')}</h3>
          <p className="small">
            {t('In Search Console, open each property → Settings → Users and permissions → Add user, enter the address above and choose “Restricted”. Read access is enough.')}
          </p>
          {data.propertiesError ? (
            <div className="error-message small">{t(data.propertiesError)}</div>
          ) : (
            <p className="muted small">
              {props.length === 0
                ? t('No property is shared with this service account yet. New access can take a few minutes to show up.')
                : props.length === 1
                  ? t('1 property found.')
                  : t('{n} properties found.', { n: props.length })}
            </p>
          )}

          <h3>{t('3. Connect websites')}</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Website')}</th>
                  <th>{t('Search Console property')}</th>
                  <th>{t('Data')}</th>
                </tr>
              </thead>
              <tbody>
                {data.websites.map(w => (
                  <SiteRow key={w.id} w={w} props={props} onSaved={setData} />
                ))}
              </tbody>
            </table>
          </div>

          <h3>{t('Options')}</h3>
          <label className="check">
            <input type="checkbox" checked={data.inspect} disabled={busy} onChange={e => send({ inspect: e.target.checked }, t('Saved.'))} />
            <span>
              {t('Check weekly whether the 50 most visited pages of each website are in Google’s index')}
              <span className="muted small"> {t('(URL Inspection API, 2,000 checks per day are free)')}</span>
            </span>
          </label>
          <div className="row gap">
            <button
              className="button"
              disabled={busy || data.running}
              onClick={async () => {
                await post('/settings/search/sync');
                setMsg({ ok: true, text: t('Sync started.') });
                setTimeout(() => reload(true), 1500);
              }}
            >
              {data.running ? t('Sync running…') : t('Sync now')}
            </button>
            <span className="muted small">{t('Runs automatically about once a day.')}</span>
          </div>
          <p className="muted small">
            {t('Google keeps search data for about 16 months; the first sync copies all of it. Older days stay here after Google drops them.')}
          </p>
        </>
      )}
    </div>
  );
}

type BingSiteMap = {
  id: string;
  name: string;
  domain: string | null;
  siteUrl: string | null;
  syncedAt: string | null;
  dataUntil: string | null;
  error: string | null;
  days: number;
};

type BingSettingsData = {
  configured: boolean;
  running: boolean;
  websites: BingSiteMap[];
  sites: { url: string; verified: boolean }[] | null;
  sitesError: string | null;
};

function suggestBing(domain: string | null, sites: { url: string }[]) {
  if (!domain) return null;
  const d = bare(domain.toLowerCase());
  return sites.find(s => bare(s.url.toLowerCase()) === d)?.url ?? null;
}

function BingSiteRow({ w, sites, onSaved }: { w: BingSiteMap; sites: { url: string; verified: boolean }[]; onSaved: (d: BingSettingsData) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (siteUrl: string) => {
    if (w.siteUrl && siteUrl !== w.siteUrl && !confirm(t('Switch the Bing site? The copied Bing data of this website is deleted and fetched again.'))) return;
    setBusy(true);
    setErr('');
    try {
      onSaved(await post<BingSettingsData>(`/settings/bing/websites/${w.id}`, { siteUrl }));
    } catch (e) {
      setErr(t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const hint = !w.siteUrl ? suggestBing(w.domain, sites) : null;
  const known = !w.siteUrl || sites.some(s => s.url === w.siteUrl);
  let status: React.ReactNode = <span className="muted">–</span>;
  if (w.siteUrl) {
    if (w.error) status = <span className="text-danger" title={w.error}>{t('Sync failed')}</span>;
    else if (!w.syncedAt) status = <span className="muted">{t('Waiting for first sync…')}</span>;
    else
      status = (
        <span className="text-ok">
          ✓ {t('{n} days', { n: w.days })}
          {w.dataUntil && <span className="muted"> · {t('until {date}', { date: new Date(`${w.dataUntil}T12:00:00`).toLocaleDateString(locale()) })}</span>}
        </span>
      );
  }
  return (
    <tr>
      <td>
        <b>{w.name}</b>
        <div className="muted small">{w.domain}</div>
      </td>
      <td>
        <select value={w.siteUrl ?? ''} disabled={busy} onChange={e => save(e.target.value)}>
          <option value="">{t('– not connected –')}</option>
          {!known && w.siteUrl && <option value={w.siteUrl}>{w.siteUrl} ({t('no access')})</option>}
          {sites.map(s => (
            <option key={s.url} value={s.url}>
              {s.url}
            </option>
          ))}
        </select>
        {hint && (
          <button className="link-button small suggest" disabled={busy} onClick={() => save(hint)}>
            {t('Connect with {property}', { property: hint })}
          </button>
        )}
        {err && <div className="error-message small">{err}</div>}
      </td>
      <td className="small">{status}</td>
    </tr>
  );
}

function BingSettings() {
  const { data: loaded, reload } = useApi<BingSettingsData>('/settings/bing');
  const [data, setData] = useState<BingSettingsData | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setData(loaded ?? null), [loaded]);
  useEffect(() => {
    if (!data?.running && !data?.websites.some(w => w.siteUrl && !w.syncedAt && !w.error)) return;
    const timer = setInterval(() => reload(true), 8000);
    return () => clearInterval(timer);
  }, [data, reload]);

  if (!data) return <Loading />;

  const send = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      setData(await post<BingSettingsData>('/settings/bing', body));
      setMsg({ ok: true, text: ok });
      setApiKey('');
    } catch (e) {
      setMsg({ ok: false, text: t((e as Error).message) });
    } finally {
      setBusy(false);
    }
  };
  const sites = data.sites ?? [];

  return (
    <div className="form search-settings">
      <p className="muted">
        {t('rustytracking copies your Bing Webmaster Tools numbers every night: search terms, clicks, pages, crawl statistics and referring backlinks. It only reads; nothing is changed at Bing.')}
      </p>

      <h3>{t('1. Bing Webmaster API key')}</h3>
      {data.configured ? (
        <div className="row gap wrap">
          <span className="text-ok small">✓ {t('API key saved')}</span>
          <button
            className="button small"
            disabled={busy}
            onClick={() => confirm(t('Remove the key? The sync stops; copied data stays.')) && send({ clear: true }, t('Key removed.'))}
          >
            {t('Remove key')}
          </button>
        </div>
      ) : (
        <ol className="small steps-list">
          <li>{t('Sign in to Bing Webmaster Tools and verify your websites.')}</li>
          <li>{t('Open Settings → API Access → Generate API Key and paste it below.')}</li>
        </ol>
      )}
      <div className="row gap wrap">
        <input
          type="password"
          value={apiKey}
          onChange={e => setApiKey(e.target.value)}
          placeholder={data.configured ? t('•••••••• saved, type to replace') : t('Bing Webmaster API key')}
          style={{ flex: '1 1 260px' }}
        />
        <button className="button primary" disabled={busy || !apiKey.trim()} onClick={() => send({ apiKey }, t('Key saved. The first sync starts in a moment.'))}>
          {t('Save key')}
        </button>
      </div>
      {msg && <div className={msg.ok ? 'success-message' : 'error-message'}>{msg.text}</div>}

      {data.configured && (
        <>
          <h3>{t('2. Connect websites')}</h3>
          {data.sitesError ? (
            <div className="error-message small">{t(data.sitesError)}</div>
          ) : (
            <p className="muted small">
              {sites.length === 0
                ? t('No verified website found in this Bing Webmaster account.')
                : sites.length === 1
                  ? t('1 website found in Bing.')
                  : t('{n} websites found in Bing.', { n: sites.length })}
            </p>
          )}
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Website')}</th>
                  <th>{t('Bing Webmaster site')}</th>
                  <th>{t('Data')}</th>
                </tr>
              </thead>
              <tbody>
                {data.websites.map(w => (
                  <BingSiteRow key={w.id} w={w} sites={sites} onSaved={setData} />
                ))}
              </tbody>
            </table>
          </div>
          <div className="row gap">
            <button
              className="button"
              disabled={busy || data.running}
              onClick={async () => {
                await post('/settings/bing/sync');
                setMsg({ ok: true, text: t('Sync started.') });
                setTimeout(() => reload(true), 1500);
              }}
            >
              {data.running ? t('Sync running…') : t('Sync now')}
            </button>
            <span className="muted small">{t('Runs automatically about once a day.')}</span>
          </div>
        </>
      )}
    </div>
  );
}
