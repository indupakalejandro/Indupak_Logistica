// ---- Reloj de esta computadora ----
// Las marcas hechas desde la web, el cierre automático de descansos y las faltas automáticas usan la hora
// de la computadora. Si está mal (o la computadora estuvo suspendida y todavía no se acomodó), registraría
// horas o días equivocados. Por eso se compara con la hora del servidor de la web (encabezado "Date")
// y, si la diferencia pasa el límite, esta computadora no registra nada hasta que se corrija.

const MAXIMO_DESFASE_MS = 2 * 60 * 1000;
const CADA_CUANTO_MS = 15 * 60 * 1000;
// Si entre dos chequeos pasó mucho más de lo esperado, la computadora estuvo suspendida.
const SALTO_SUSPENSION_MS = 90 * 1000;

let desfaseMs = 0;
let comprobado = false;
let ultimoLatido = Date.now();
let comprobando = null;

const dos = n => String(n).padStart(2, '0');
const horaTexto = ms => { const d = new Date(ms); return `${dos(d.getDate())}/${dos(d.getMonth() + 1)} ${dos(d.getHours())}:${dos(d.getMinutes())}`; };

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
            desfaseMs = servidor + 500 - (antes + despues) / 2;
            comprobado = true;
        } catch {
            // Sin conexión no se puede saber; se mantiene lo último que se comprobó.
        } finally {
            comprobando = null;
            actualizarAviso();
        }
    })();
    return comprobando;
}

// true si se sabe que la hora de esta computadora está mal.
export const relojDesfasado = () => comprobado && Math.abs(desfaseMs) > MAXIMO_DESFASE_MS;
// true si la hora se comprobó y está bien (para lo que el sistema hace solo, sin que nadie lo pida).
export const relojConfirmado = () => comprobado && !relojDesfasado() && Date.now() - ultimoLatido < SALTO_SUSPENSION_MS;

export function textoRelojDesfasado() {
    const minutos = Math.round(Math.abs(desfaseMs) / 60000);
    return `La hora de esta computadora está mal: marca ${horaTexto(Date.now())} y la hora real es ${horaTexto(Date.now() + desfaseMs)} `
        + `(${minutos >= 60 ? `${Math.floor(minutos / 60)} h ${minutos % 60} min` : `${minutos} min`} de diferencia). `
        + 'Hasta que la corrijas, desde esta computadora no se registran marcas ni cambios de horario.';
}

function actualizarAviso() {
    let aviso = document.getElementById('aviso-reloj');
    if (!relojDesfasado()) {
        aviso?.remove();
        return;
    }
    if (!aviso) {
        aviso = document.createElement('div');
        aviso.id = 'aviso-reloj';
        aviso.setAttribute('role', 'alert');
        document.body.appendChild(aviso);
    }
    aviso.innerHTML = `<i class="bi bi-clock-history"></i><span>${textoRelojDesfasado()}</span>
        <button type="button" onclick="comprobarRelojAhora()">Ya la corregí</button>`;
}

window.comprobarRelojAhora = () => comprobarReloj();

export function iniciarControlReloj() {
    comprobarReloj();
    setInterval(comprobarReloj, CADA_CUANTO_MS);
    // Latido: detecta que la computadora se despertó de una suspensión y vuelve a comprobar enseguida.
    setInterval(() => {
        const ahora = Date.now();
        const salto = ahora - ultimoLatido > SALTO_SUSPENSION_MS;
        ultimoLatido = ahora;
        if (salto) comprobarReloj();
    }, 15 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) comprobarReloj(); });
    window.addEventListener('online', () => comprobarReloj());
}
