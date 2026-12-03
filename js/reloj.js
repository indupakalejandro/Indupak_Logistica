// ---- Hora del sistema ----
// Las marcas hechas desde la web, el cierre automático de descansos y las faltas automáticas no usan
// la hora de la computadora (puede estar mal puesta, o atrasada después de una suspensión): usan la hora
// del servidor de la web (encabezado "Date"). Se mide la diferencia con el reloj de la computadora y
// se corrige sola, sin que nadie tenga que hacer nada.

const CADA_CUANTO_MS = 15 * 60 * 1000;
// Si entre dos latidos pasó mucho más de lo esperado, la computadora estuvo suspendida.
const SALTO_SUSPENSION_MS = 90 * 1000;

let desfaseMs = 0;
let comprobado = false;
let ultimoLatido = Date.now();
let comprobando = null;

// Hora real (la del servidor), con la última diferencia medida.
export const ahoraMs = () => Date.now() + desfaseMs;
export const ahora = () => new Date(ahoraMs());

export function comprobarReloj() {
    if (comprobando) return comprobando;
    comprobando = (async () => {
        try {
            const antes = Date.now();
            const respuesta = await fetch(`${location.origin}${location.pathname}?reloj=${antes}`, { method: 'HEAD', cache: 'no-store' });
            const despues = Date.now();
            const servidor = Date.parse(respuesta.headers.get('Date') || '');
            if (!Number.isFinite(servidor)) return;
            // El encabezado viene en segundos enteros: se compara con el punto medio del pedido.
            const medido = servidor + 500 - (antes + despues) / 2;
            // Diferencias de un par de segundos son ruido de la red: no se corrigen.
            desfaseMs = Math.abs(medido) < 2000 ? 0 : medido;
            if (Math.abs(medido) >= 60000) console.info(`Reloj de esta computadora corrido ${Math.round(medido / 60000)} min: se usa la hora del servidor.`);
            comprobado = true;
        } catch {
            // Sin conexión no se puede medir; se mantiene la última diferencia.
        } finally {
            comprobando = null;
        }
    })();
    return comprobando;
}

// true si la hora se midió y la computadora no se acaba de despertar de una suspensión:
// recién ahí el sistema hace las tareas automáticas (cerrar descansos, faltas del día anterior).
export const relojConfirmado = () => comprobado && Date.now() - ultimoLatido < SALTO_SUSPENSION_MS;

export function iniciarControlReloj() {
    comprobarReloj();
    setInterval(comprobarReloj, CADA_CUANTO_MS);
    // Latido: detecta que la computadora se despertó de una suspensión y vuelve a medir enseguida.
    setInterval(() => {
        const ahoraLocal = Date.now();
        const salto = ahoraLocal - ultimoLatido > SALTO_SUSPENSION_MS;
        ultimoLatido = ahoraLocal;
        if (salto) {
            // Hasta volver a medir, las tareas automáticas esperan.
            comprobado = false;
            comprobarReloj();
        }
    }, 15 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) comprobarReloj(); });
    window.addEventListener('online', () => comprobarReloj());
}
