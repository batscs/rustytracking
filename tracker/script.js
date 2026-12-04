/* rustytracking tracker — protocol compatible with Umami's tracker (MIT). */
(window => {
  const {
    screen: { width, height },
    navigator: { language, doNotTrack: ndnt, msDoNotTrack: msdnt },
    location,
    document,
    history,
    top,
    doNotTrack,
  } = window;
  const { currentScript, referrer } = document;
  const globalConfig = window.umamiConfig || {};
  if (!currentScript && !globalConfig.websiteId) return;

  const { hostname, href, origin } = location;

  let localStorage;
  try {
    localStorage = href.startsWith('data:') ? undefined : window.localStorage;
  } catch (e) {
    /* access denied */
  }

  const _data = 'data-';
  const _false = 'false';
  const _true = 'true';
  const attr = currentScript ? currentScript.getAttribute.bind(currentScript) : () => null;
  const toCamelCase = value => value.replace(/-([a-z])/g, m => m[1].toUpperCase());
  const config = value => {
    const fromAttr = attr(`${_data}${value}`);
    if (fromAttr != null) return fromAttr;
    const fromGlobal = globalConfig[toCamelCase(value)];
    if (fromGlobal == null || typeof fromGlobal === 'function') return null;
    return Array.isArray(fromGlobal) ? fromGlobal.join(',') : String(fromGlobal);
  };

  const getBeforeSend = () => {
    const name = config('before-send');
    const callback = name ? window[name] : globalConfig.beforeSend;
    return typeof callback === 'function' ? callback : undefined;
  };

  const website = config('website-id');
  const hostUrl = config('host-url');
  const distinctId = config('distinct-id') || undefined;
  const tag = config('tag') || undefined;
  const salt = config('salt') || undefined;
  const saltRotation = config('salt-rotation');
  const autoTrack = config('auto-track') !== _false;
  const dnt = config('do-not-track') === _true;
  const excludeSearch = config('exclude-search') === _true;
  const excludeHash = config('exclude-hash') === _true;
  const domain = config('domains') || '';
  const credentials = config('fetch-credentials') || 'omit';
  const autoPageview = config('auto-pageview') !== _false;

  const domains = domain.split(',').map(n => n.trim());
  const host =
    hostUrl ||
    '__COLLECT_API_HOST__' ||
    (currentScript ? currentScript.src.split('/').slice(0, -1).join('/') : '');

  if (!currentScript && !host) return;

  const endpoint = `${host.replace(/\/$/, '')}__COLLECT_API_ENDPOINT__`;
  const screen = `${width}x${height}`;
  const eventRegex = /data-umami-event-([\w-_]+)/;
  const eventNameAttribute = `${_data}umami-event`;
  const delayDuration = 300;

  /* Helpers */

  const normalize = raw => {
    if (!raw) return raw;
    try {
      const u = new URL(raw, location.href);
      if (excludeSearch) u.search = '';
      if (excludeHash) u.hash = '';
      return u.toString();
    } catch (e) {
      return raw;
    }
  };

  const stripOrigin = url =>
    url === origin || (url && url.startsWith(`${origin}/`)) ? url.slice(origin.length) : url;

  const getSalt = () => {
    if (salt) return salt;
    const length = { hourly: 13, daily: 10, weekly: 10, monthly: 7 }[saltRotation];
    if (!length) return undefined;
    const now = new Date();
    if (saltRotation === 'weekly') now.setUTCDate(now.getUTCDate() - now.getUTCDay());
    return now.toISOString().slice(0, length);
  };

  const isAutomated = () =>
    !!window.navigator.webdriver ||
    !!(window._phantom || window.__nightmare || window.callPhantom || window.domAutomation || window.domAutomationController) ||
    width === 0 ||
    height === 0;

  const getPayload = () => ({
    website,
    screen,
    language,
    title: document.title,
    hostname,
    url: currentUrl,
    referrer: stripOrigin(currentRef),
    tag,
    id: identity ? identity : undefined,
    salt: getSalt(),
    bot: isAutomated() || undefined,
  });

  const hasDoNotTrack = () => {
    const v = doNotTrack || ndnt || msdnt;
    return v === 1 || v === '1' || v === 'yes';
  };

  /* Event handlers */

  const handlePush = (_state, _title, url) => {
    if (!url) return;
    currentRef = currentUrl;
    currentUrl = normalize(url.toString());
    if (currentUrl !== currentRef && autoPageview) {
      setTimeout(track, delayDuration);
    }
  };

  const handlePathChanges = () => {
    const hook = (_this, method, callback) => {
      const orig = _this[method];
      return (...args) => {
        const result = orig.apply(_this, args);
        callback.apply(null, args);
        return result;
      };
    };
    history.pushState = hook(history, 'pushState', handlePush);
    history.replaceState = hook(history, 'replaceState', handlePush);
  };

  const handleClicks = () => {
    const trackElement = async el => {
      const eventName = el.getAttribute(eventNameAttribute);
      if (eventName) {
        const eventData = {};
        el.getAttributeNames().forEach(name => {
          const match = name.match(eventRegex);
          if (match) eventData[match[1]] = el.getAttribute(name);
        });
        return track(eventName, eventData);
      }
    };
    const onClick = e => {
      const el = e.target;
      if (!el || typeof el.closest !== 'function') return;
      const eventEl = el.closest(`[${eventNameAttribute}]`);
      if (!eventEl) return;

      if (eventEl.tagName === 'A' && eventEl.href) {
        const { href: linkHref, target } = eventEl;
        const external =
          target === '_blank' || e.ctrlKey || e.shiftKey || e.metaKey || (e.button && e.button === 1);
        if (!external) e.preventDefault();
        return trackElement(eventEl).finally(() => {
          if (!external) {
            (target === '_top' ? top.location : location).href = linkHref;
          }
        });
      }
      return trackElement(eventEl);
    };
    document.addEventListener('click', onClick, true);
  };

  /* Tracking */

  const trackingDisabled = () =>
    disabled ||
    !website ||
    (localStorage && localStorage.getItem('umami.disabled')) ||
    (window.name === 'umami.disabled' && top !== window) ||
    (domain && !domains.includes(hostname)) ||
    (dnt && hasDoNotTrack());

  const send = async (payload, type = 'event') => {
    if (trackingDisabled()) return;

    const callback = getBeforeSend();
    if (typeof callback === 'function') {
      payload = await Promise.resolve(callback(type, payload));
    }
    if (!payload) return;

    try {
      const headers = {
        'Content-Type': 'application/json',
        'x-umami-website-id': website,
        'x-umami-hostname': hostname,
      };
      if (typeof cache !== 'undefined') headers['x-umami-cache'] = cache;
      const res = await fetch(endpoint, {
        keepalive: true,
        method: 'POST',
        body: JSON.stringify({ type, payload }),
        headers,
        credentials,
      });
      const data = await res.json();
      if (data) {
        disabled = !!data.disabled;
        cache = data.cache;
      }
    } catch (e) {
      /* ignore */
    }
  };

  const handleEngagement = () => {
    if (isAutomated()) return;
    let sent = false;
    const events = ['scroll', 'touchstart', 'keydown', 'pointerdown'];
    const onEngage = () => {
      if (sent) return;
      sent = true;
      events.forEach(ev => window.removeEventListener(ev, onEngage, { capture: true }));
      void send(getPayload(), 'engage');
    };
    events.forEach(ev => window.addEventListener(ev, onEngage, { capture: true, passive: true }));
  };

  const init = () => {
    if (!initialized) {
      initialized = true;
      if (autoPageview) track();
      handlePathChanges();
      handleClicks();
      handleEngagement();
    }
  };

  const track = (name, data) => {
    if (typeof name === 'string') return send({ ...getPayload(), name, data });
    if (typeof name === 'object') return send({ ...name });
    if (typeof name === 'function') return send(name(getPayload()));
    return send(getPayload());
  };

  const identify = (id, data) => {
    const nextIdentity = typeof id === 'string' ? id : id && id.id;
    if (nextIdentity !== undefined) identity = nextIdentity;
    return send({ ...getPayload(), data: typeof id === 'object' ? id : data }, 'identify');
  };

  /* Start */

  let currentUrl = normalize(href);
  let currentRef = normalize(referrer);
  let initialized = false;
  let disabled = false;
  let cache;
  let identity = distinctId;

  if (!window.umami) {
    window.umami = {
      track,
      identify,
      getSession: () => ({ cache, website }),
      captureException: async () => {},
    };
  }

  if (distinctId) {
    void identify(distinctId);
  }

  if (autoTrack && !trackingDisabled()) {
    if (document.readyState === 'complete') {
      init();
    } else {
      document.addEventListener('readystatechange', init, true);
    }
  }
})(window);
