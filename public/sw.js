const CACHE_NAME = 'debtsync-cache-v11';
const FONT_CACHE_NAME = 'debtsync-static-assets-fonts-v1';

const PRECACHE_ASSETS = [
  '/manifest.json',
  '/favicon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Offline — DebtSync</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f1f5f9; display: flex; min-height: 100dvh; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 380px; width: 100%; background: #1e293b; border: 1px solid rgba(148,163,184,0.2); border-radius: 20px; padding: 28px; text-align: center; box-shadow: 0 20px 45px rgba(0,0,0,0.45); }
    .badge { width: 52px; height: 52px; margin: 0 auto 14px; border-radius: 14px; background: rgba(0,166,178,0.16); display: flex; align-items: center; justify-content: center; font-size: 24px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #94a3b8; }
    button { border: 0; cursor: pointer; background: #00818d; color: #fff; font-weight: 700; font-size: 14px; padding: 12px 22px; border-radius: 12px; width: 100%; min-height: 44px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">📡</div>
    <h1>You&apos;re Offline</h1>
    <p>DebtSync can&apos;t reach the network right now. Reconnect to view your latest synced ledgers and repayments.</p>
    <button onclick="window.location.reload()">Try Again</button>
  </div>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((name) => {
            if (name !== CACHE_NAME && name !== FONT_CACHE_NAME) {
              return caches.delete(name);
            }
            if (name === CACHE_NAME) {
              return caches.open(name).then((cache) =>
                cache.keys().then((requests) =>
                  Promise.all(
                    requests
                      .filter(
                        (req) =>
                          req.url.includes('/share') ||
                          req.url.includes('/accept') ||
                          req.url.includes('/admin')
                      )
                      .map((req) => cache.delete(req))
                  )
                )
              );
            }
            return Promise.resolve(true);
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CLEAR_AUTH_CACHE') {
    event.waitUntil(
      caches.keys().then((names) =>
        Promise.all(
          names
            .filter((name) => name !== FONT_CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
    );
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== 'GET') return;

  // Cache Google Fonts stylesheets & font files cleanly (cache-first for static immutable fonts)
  if (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(
      caches.open(FONT_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        try {
          const response = await fetch(event.request);
          if (response && (response.status === 200 || response.type === 'opaque')) {
            cache.put(event.request, response.clone()).catch(() => {});
          }
          return response;
        } catch {
          return new Response('', { status: 503, statusText: 'Font Unavailable Offline' });
        }
      })
    );
    return;
  }

  // Skip cross-origin requests, localhost dev, and sensitive dynamic routes
  if (
    url.origin !== self.location.origin ||
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.pathname.startsWith('/share') ||
    url.pathname.startsWith('/accept') ||
    url.pathname.startsWith('/api') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/auth')
  ) {
    return;
  }

  // Network-first for same-origin requests with crisp offline HTML fallback for navigations
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(event.request, responseClone).catch(() => {}))
            .catch(() => {});
        }
        return networkResponse;
      })
      .catch(async () => {
        try {
          const matched = await caches.match(event.request);
          if (matched) return matched;
        } catch {}
        if (event.request.mode === 'navigate') {
          return new Response(OFFLINE_HTML, {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return new Response('Offline mode — resource unavailable', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      })
  );
});

// ─── Background Web Push ────────────────────────────────────────────────────
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'DebtSync', body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'DebtSync';
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    data: { url: data.url || '/transactions' },
  };

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const appFocused = clients.some((c) => c.focused && c.visibilityState === 'visible');
      if (appFocused) return undefined;
      return self.registration.showNotification(title, options);
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(
    (event.notification.data && event.notification.data.url) || '/transactions',
    self.location.origin
  ).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
          if ('navigate' in client) client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
