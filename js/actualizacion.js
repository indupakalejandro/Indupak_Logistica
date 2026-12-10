// ---- Actualización automática ----
// Cuando se sube una versión nueva de la web, el navegador puede seguir usando los archivos viejos que
// tiene guardados (por eso hacía falta Shift+F5). Este módulo revisa cada tanto si algún archivo propio
// de la web cambió en el servidor; si cambió, descarga los nuevos y recarga la página sola, en un momento
// en que nadie esté escribiendo ni tenga una ventana abierta. La sesión no se pierde: el ingreso queda
// guardado en el navegador, igual que con una recarga común.

import { showNotification } from './ui.js';

const CADA_CUANTO_MS = 5 * 60 * 1000;
const ESPERA_SI_OCUPADO_MS = 20 * 1000;
const MIN_ENTRE_REVISIONES_MS = 60 * 1000;
const CLAVE_RECARGA = 'indupak-actualizacion-recarga';

let archivos = [];
// Por archivo: la etiqueta que dio el servidor (ETag o fecha) y un resumen del contenido de la versión en uso.
// La etiqueta sola no alcanza: GitHub Pages la puede dar distinta según qué servidor responda aunque el
// archivo sea el mismo, y eso hacía que el sistema "se actualizara" sin haber subido nada. Por eso, cuando
// la etiqueta cambia, se baja el archivo y se compara el contenido; solo si el contenido es otro se recarga.
const base = new Map();
let ultimaRevision = 0;
let revisando = null;
let recargaPendiente = false;

// Archivos propios de la web (no los de otras páginas como Bootstrap o Firebase): la página y los .js/.css.
function archivosPropios() {
    const pagina = `${location.origin}${location.pathname}`;
    const lista = new Set([pagina]);
    for (const r of performance.getEntriesByType('resource')) {
        let url;
        try { url = new URL(r.name); } catch { continue; }
        if (url.origin !== location.origin) continue;
        if (!/\.(js|css)$/i.test(url.pathname)) continue;
        lista.add(`${url.origin}${url.pathname}`);
    }
    return [...lista];
}

function resumenTexto(texto) {
    let h = 0;
    for (let i = 0; i < texto.length; i++) h = (h * 31 + texto.charCodeAt(i)) | 0;
    return `t${texto.length}:${h}`;
}

async function etiquetaEnServidor(url) {
    try {
        const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (!r.ok) return null;
        return (r.headers.get('ETag') || r.headers.get('Last-Modified') || '').replace(/^W\//, '') || null;
    } catch {
        return null; // Sin conexión: no se sabe, no se hace nada.
    }
}

// modo 'no-store': lo que hay en el servidor ahora; 'force-cache': la copia que este navegador tiene guardada.
async function contenido(url, modo) {
    try {
        const r = await fetch(url, { cache: modo });
        if (!r.ok || r.type === 'opaque') return null;
        return resumenTexto(await r.text());
    } catch {
        return null;
    }
}
function hayAlguienTrabajando() {
    if (document.querySelector('.modal.show')) return true;
    const activo = document.activeElement;
    if (!activo || document.hidden) return false;
    return activo.matches('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=""], [contenteditable=true]');
}

async function descargarYRecargar() {
    if (hayAlguienTrabajando()) {
        if (!recargaPendiente) {
            recargaPendiente = true;
            showNotification('Hay una versión nueva del sistema: se va a actualizar sola cuando termines lo que estás cargando.', 'info', 6000);
        }
        setTimeout(descargarYRecargar, ESPERA_SI_OCUPADO_MS);
        return;
    }
    // Se bajan de nuevo todos los archivos para que la recarga use los nuevos y no los guardados.
    await Promise.all(archivos.map(url => fetch(url, { cache: 'reload' }).catch(() => null)));
    sessionStorage.setItem(CLAVE_RECARGA, String(Date.now()));
    location.reload();
}

async function revisar({ alAbrir = false } = {}) {
    if (revisando || recargaPendiente) return revisando;
    if (!navigator.onLine) return;
    ultimaRevision = Date.now();
    revisando = (async () => {
        try {
            let cambio = false;
            await Promise.all(archivos.map(async url => {
                const etiqueta = await etiquetaEnServidor(url);
                const anterior = base.get(url);
                if (!alAbrir && anterior && etiqueta && etiqueta === anterior.etiqueta) return;   // nada nuevo
                const enServidor = await contenido(url, 'no-store');
                if (!enServidor) return;
                // Al abrir se compara contra la copia guardada (la que se está usando ahora).
                const enUso = alAbrir ? await contenido(url, 'force-cache') : anterior?.contenido;
                if (enUso && enUso !== enServidor) cambio = true;
                else base.set(url, { etiqueta, contenido: enServidor });
            }));
            if (!cambio) return;
            // Evita recargar en bucle (por ejemplo mientras GitHub termina de publicar en todos sus servidores).
            const ultimaRecarga = Number(sessionStorage.getItem(CLAVE_RECARGA) || 0);
            if (Date.now() - ultimaRecarga < 5 * 60 * 1000) return;
            await descargarYRecargar();
        } finally {
            revisando = null;
        }
    })();
    return revisando;
}
function revisarSiCorresponde() {
    if (Date.now() - ultimaRevision < MIN_ENTRE_REVISIONES_MS) return;
    revisar();
}

export function iniciarActualizacionAutomatica() {
    archivos = archivosPropios();
    const recienActualizado = Number(sessionStorage.getItem(CLAVE_RECARGA) || 0);
    if (recienActualizado && Date.now() - recienActualizado < 60 * 1000) {
        setTimeout(() => showNotification('El sistema se actualizó a la última versión.', 'success', 4000), 1500);
    }
    // Al abrir: si el navegador cargó archivos viejos guardados, se actualiza enseguida.
    revisar({ alAbrir: true });
    setInterval(revisarSiCorresponde, CADA_CUANTO_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) revisarSiCorresponde(); });
    window.addEventListener('online', revisarSiCorresponde);
}
