const cacheName = 'ironlog-shell-v26';
const shell = ['./', './index.html', './app.js?v=26', './config.js', './workout-title.mjs?v=26', './style.css?v=26',
  './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png',
  './pose-obliquecrunch.svg', './pose-pronehipextension.svg', './pose-sidelyinglegcircles.svg', './pose-abduction.svg', './pose-adduction.svg', './pose-bicycle.svg', './pose-chestpress.svg', './pose-crunch.svg', './pose-curl.svg', './pose-deadbug.svg', './pose-declinecrunch.svg', './pose-glutepress.svg', './pose-hacksquat.svg', './pose-hipthrust.svg', './pose-lateralraise.svg', './pose-legextension.svg', './pose-legpress.svg', './pose-lyingcurl.svg', './pose-neckiso.svg', './pose-plank.svg', './pose-pulldown.svg', './pose-pushdown.svg', './pose-rdl.svg', './pose-reversecrunch.svg', './pose-rotation.svg', './pose-row.svg', './pose-seatedcalf.svg', './pose-seatedcurl.svg', './pose-sideplank.svg', './pose-standingcalf.svg', './pose-standingcurl.svg', './pose-tibband.svg', './pose-tibraise.svg'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('ironlog-shell-') && key !== cacheName)
    .map(key => caches.delete(key)))));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request, {cache:'no-cache'}).catch(() => caches.match('./index.html')));
    return;
  }
  const expected = shell.some(path => new URL(path, self.registration.scope).href === request.url);
  if (expected) event.respondWith(caches.open(cacheName).then(cache => cache.match(request))
    .then(response => response || fetch(request)));
});
