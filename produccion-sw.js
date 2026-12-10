// Guarda la página de carga de producción en la PC para que abra aunque no haya internet.
// - La página: siempre intenta bajar la versión nueva; la guardada se usa solo sin conexión.
// - Las librerías de Firebase (versión fija): se guardan la primera vez y se usan siempre.
// Solo actúa sobre produccion.html y lo que ella carga: el resto del sistema no se ve afectado.
// - Lo de las etiquetas (js/etiquetas-*.js y js/qz-tray.js): siempre la versión nueva; la guardada sin conexión.
const CACHE = 'indupak-produccion-v4';
const ETIQUETAS = /\/js\/(etiquetas-[a-z]+|qz-tray)\.js$/;
const PAGINA = new URL('produccion.html', self.registration.scope.replace(/produccion$/, '')).href;

self.addEventListener('install', evento => {
    self.skipWaiting();
    evento.waitUntil(caches.open(CACHE).then(c => c.add(new Request(PAGINA, { cache: 'reload' }))).catch(() => {}));
});

self.addEventListener('activate', evento => evento.waitUntil((async () => {
    for (const nombre of await caches.keys()) if (nombre !== CACHE) await caches.delete(nombre);
    await self.clients.claim();
})()));

self.addEventListener('fetch', evento => {
    const pedido = evento.request;
    if (pedido.method !== 'GET') return;
    const url = new URL(pedido.url);

    if (url.origin === location.origin && url.pathname.endsWith('/produccion.html')) {
        evento.respondWith(
            fetch(url.href, { cache: 'no-store' })
                .then(respuesta => {
                    if (respuesta.ok) {
                        const copia = respuesta.clone();
                        caches.open(CACHE).then(c => c.put(PAGINA, copia));
                    }
                    return respuesta;
                })
                .catch(() => caches.match(PAGINA))
        );
        return;
    }

    if (url.origin === location.origin && ETIQUETAS.test(url.pathname)) {
        evento.respondWith(
            fetch(url.href, { cache: 'no-store' })
                .then(respuesta => {
                    if (respuesta.ok) {
                        const copia = respuesta.clone();
                        caches.open(CACHE).then(c => c.put(url.href, copia));
                    }
                    return respuesta;
                })
                .catch(() => caches.match(url.href))
        );
        return;
    }

    if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
        evento.respondWith(
            caches.match(pedido).then(guardada => guardada || fetch(pedido).then(respuesta => {
                if (respuesta.ok) {
                    const copia = respuesta.clone();
                    caches.open(CACHE).then(c => c.put(pedido, copia));
                }
                return respuesta;
            }))
        );
    }
});
