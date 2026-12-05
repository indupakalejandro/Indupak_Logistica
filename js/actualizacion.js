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
let firmasIniciales = new Map();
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

// Algo que cambia cuando cambia el archivo: ETag o fecha de modificación; si el servidor no los da, el contenido.
async function firmaDeRespuesta(respuesta) {
    if (!respuesta.ok) return null;
    const etiqueta = respuesta.headers.get('ETag') || respuesta.headers.get('Last-Modified');
    if (etiqueta) return etiqueta.replace(/^W\//, '');
    if (respuesta.type === 'opaque') return null;
    return resumenTexto(await respuesta.text());
}

async function firmaEnServidor(url) {
    try {
        const cabecera = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (cabecera.ok && (cabecera.headers.get('ETag') || cabecera.headers.get('Last-Modified'))) {
            return firmaDeRespuesta(cabecera);
        }
        return firmaDeRespuesta(await fetch(url, { cache: 'no-store' }));
    } catch {
        return null; // Sin conexión: no se sabe, no se hace nada.
    }
}

// La versión que este navegador tiene guardada (la que se está usando).
async function firmaGuardada(url) {
    try {
        return await firmaDeRespuesta(await fetch(url, { cache: 'force-cache' }));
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

async function revisar({ contraLoGuardado = false } = {}) {
    if (revisando || recargaPendiente) return revisando;
    if (!navigator.onLine) return;
    ultimaRevision = Date.now();
    revisando = (async () => {
        try {
            const enServidor = await Promise.all(archivos.map(firmaEnServidor));
            let cambio = false;
            for (let i = 0; i < archivos.length; i++) {
                const nueva = enServidor[i];
                if (!nueva) continue;
                let anterior = firmasIniciales.get(archivos[i]);
                if (contraLoGuardado) {
                    anterior = await firmaGuardada(archivos[i]);
                    // Se toma como punto de partida lo que hay en el servidor ahora.
                    firmasIniciales.set(archivos[i], nueva);
                }
                if (anterior && anterior !== nueva) cambio = true;
            }
            if (!cambio) return;
            // Evita recargar en bucle si algo raro hace que la diferencia no desaparezca.
            const ultimaRecarga = Number(sessionStorage.getItem(CLAVE_RECARGA) || 0);
            if (contraLoGuardado && Date.now() - ultimaRecarga < 2 * 60 * 1000) return;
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
    revisar({ contraLoGuardado: true });
    setInterval(revisarSiCorresponde, CADA_CUANTO_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) revisarSiCorresponde(); });
    window.addEventListener('online', revisarSiCorresponde);
}
