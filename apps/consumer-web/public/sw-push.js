/* global self */
/* T023 (spec 011): Service worker para Web Push do consumidor. */
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  const title = data.title || 'Koovela';
  const options = {
    body: data.body || 'Você tem um novo aviso.',
    data: { url: data.url || '/avisos' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/avisos';
  event.waitUntil(self.clients.openWindow(targetUrl));
});
