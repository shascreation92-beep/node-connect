// Shows alerts sent to this device, even when the panel is closed.
self.addEventListener('push', (event) => {
  const { title = 'Node Connect', text = '' } = event.data?.json() || {};
  event.waitUntil(self.registration.showNotification(title, { body: text, icon: '/icon-512.png', badge: '/icon.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow('/'))));
});
