import { state } from './state.js';

// --- Custom Alert and Confirm Modals ---
let currentConfirmCallback = null;

export function showNotification(message, type = 'info', duration = 3500) {
    let container = document.getElementById('app-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'app-toast-container';
        document.body.appendChild(container);
    }

    const toastEl = document.createElement('div');
    toastEl.className = 'glass-toast toast align-items-center border-0';
    toastEl.setAttribute('role', 'alert');
    toastEl.setAttribute('aria-live', 'assertive');
    toastEl.setAttribute('aria-atomic', 'true');

    let iconHtml = '<i class="bi bi-info-circle-fill text-info fs-5 flex-shrink-0"></i>';
    if (type === 'success') {
        iconHtml = '<i class="bi bi-check-circle-fill text-success fs-5 flex-shrink-0"></i>';
    } else if (type === 'danger' || type === 'error') {
        iconHtml = '<i class="bi bi-exclamation-circle-fill text-danger fs-5 flex-shrink-0"></i>';
    } else if (type === 'warning') {
        iconHtml = '<i class="bi bi-exclamation-triangle-fill text-warning fs-5 flex-shrink-0"></i>';
    }

    toastEl.innerHTML = `
        <div class="toast-body">
            ${iconHtml}
            <div class="flex-grow-1">${message}</div>
            <button type="button" class="btn-close me-1 m-auto" data-bs-dismiss="toast" aria-label="Cerrar"></button>
        </div>
    `;

    container.appendChild(toastEl);
    const bsToast = new bootstrap.Toast(toastEl, { autohide: true, delay: duration });
    bsToast.show();
    toastEl.addEventListener('hidden.bs.toast', () => {
        toastEl.remove();
    });
}
window.showNotification = showNotification;
window.showToast = showNotification;

export function showAlert(message, type = 'info') {
    if (type === 'info' && /error|fall|inválid|obligatori|no se encontr|complet|negativ/i.test(message)) {
        type = 'danger';
    } else if (type === 'info' && /éxito|guardad|correct|actualizad|generad|añadid|cread/i.test(message)) {
        type = 'success';
    }
    showNotification(message, type);
}
window.showAlert = showAlert;

export function parseCantidad(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    const normalized = String(val).trim().replace(',', '.');
    const parsed = parseFloat(normalized);
    return isNaN(parsed) ? 0 : parsed;
}
window.parseCantidad = parseCantidad;

export function formatCantidad(val, maxDecimals = 3) {
    if (val === null || val === undefined || val === '') return '0';
    const n = Number(val);
    if (isNaN(n)) return '0';
    if (n % 1 === 0) return n.toString();
    return parseFloat(n.toFixed(maxDecimals)).toString();
}
window.formatCantidad = formatCantidad;

export function showConfirm(message, callback) {
    document.getElementById('customConfirmModalBody').innerHTML = message;
    currentConfirmCallback = callback;
    const confirmModal = new bootstrap.Modal(document.getElementById('customConfirmModal'));
    confirmModal.show();
}
window.showConfirm = showConfirm;

document.getElementById('customConfirmBtn').addEventListener('click', () => {
    if (currentConfirmCallback) {
        currentConfirmCallback(true);
    }
    bootstrap.Modal.getInstance(document.getElementById('customConfirmModal')).hide();
    currentConfirmCallback = null;
});

// --- Panel Handlers Registry ---
// Other modules register their render functions here to avoid circular imports
export const panelHandlers = {};

// Map panel IDs to display names for the dropdown
// Secciones que en el celular viven en la hoja "Más".
const SECCIONES_SECUNDARIAS = ['pagos', 'bobinas', 'contactos', 'control', 'termos', 'produccion', 'configuracion'];

function marcarSeccionActiva(panelId) {
    document.querySelectorAll('.dock-item[data-panel], .hoja-mas-item[data-panel]').forEach(boton => {
        const activa = boton.dataset.panel === panelId;
        boton.classList.toggle('active', activa);
        if (activa) boton.setAttribute('aria-current', 'page');
        else boton.removeAttribute('aria-current');
    });
    document.querySelector('.dock-mas')?.classList.toggle('active', SECCIONES_SECUNDARIAS.includes(panelId));
    iniciarBurbujaDock();
    moverBurbujaDock();
    iniciarRepliegueBarra();
    programarRepliegueBarra();
}

// ---- Barra que se repliega: a los 2 s en la misma sección quedan solo la sección actual y la lupa ----
const REPLIEGUE_MS = 2000;
let temporizadorRepliegue = 0;
let repliegueIniciado = false;

// Solo cuenta como "en uso" el mouse encima de las secciones o el teclado (foco visible) sobre ellas.
// El foco que deja un clic con el mouse no cuenta: antes eso dejaba la barra abierta para siempre.
// La lupa es independiente: usarla abre solo el buscador, no las secciones.
function barraEnUso(barra) {
    const dock = barra.querySelector('.dock');
    return !!dock && (dock.matches(':hover') || !!dock.querySelector(':focus-visible'));
}

function cambiarRepliegue(barra, replegar) {
    if (barra.classList.contains('replegada') === replegar) return;
    barra.classList.toggle('replegada', replegar);
    seguirBurbujaDurante(700);
}

function programarRepliegueBarra() {
    const barra = document.querySelector('.barra-app');
    if (!barra) return;
    clearTimeout(temporizadorRepliegue);
    cambiarRepliegue(barra, false);
    const intentar = () => {
        // Si en ese momento se está usando, vuelve a probar en un rato en vez de quedarse abierta.
        if (barraEnUso(barra)) temporizadorRepliegue = setTimeout(intentar, 600);
        else cambiarRepliegue(barra, true);
    };
    temporizadorRepliegue = setTimeout(intentar, REPLIEGUE_MS);
}

function iniciarRepliegueBarra() {
    if (repliegueIniciado) return;
    const barra = document.querySelector('.barra-app');
    const dock = barra?.querySelector('.dock');
    if (!barra || !dock) return;
    repliegueIniciado = true;
    // Solo pasar por las secciones despliega la barra; la lupa queda afuera.
    dock.addEventListener('pointerenter', evento => {
        if (evento.pointerType === 'touch') return;
        clearTimeout(temporizadorRepliegue);
        cambiarRepliegue(barra, false);
    });
    dock.addEventListener('pointerleave', evento => {
        if (evento.pointerType !== 'touch') programarRepliegueBarra();
    });
    dock.addEventListener('focusin', () => {
        if (dock.querySelector(':focus-visible')) {
            clearTimeout(temporizadorRepliegue);
            cambiarRepliegue(barra, false);
        }
    });
    dock.addEventListener('focusout', () => setTimeout(() => {
        if (!dock.matches(':focus-within') && barra.classList.contains('replegada') === false) programarRepliegueBarra();
    }));
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) programarRepliegueBarra();
    });
}

// Mientras la barra se abre o se cierra, la burbuja se pega al botón cuadro a cuadro (sin su propia transición),
// así acompaña el movimiento en vez de perseguirlo con saltos.
let burbujaSiguiendoHasta = 0;
function seguirBurbujaDurante(ms) {
    const burbuja = document.querySelector('.dock-burbuja');
    if (!burbuja) return;
    const yaSiguiendo = performance.now() < burbujaSiguiendoHasta;
    burbujaSiguiendoHasta = performance.now() + ms;
    if (yaSiguiendo) return;
    burbuja.classList.add('siguiendo');
    const paso = () => {
        moverBurbujaDock();
        if (performance.now() < burbujaSiguiendoHasta) requestAnimationFrame(paso);
        else burbuja.classList.remove('siguiendo');
    };
    requestAnimationFrame(paso);
}

// ---- Vidrio líquido: el brillo sigue al puntero sobre la barra ----
const SUPERFICIES_CON_BRILLO = '.dock, .dock-buscador';
document.addEventListener('pointermove', evento => {
    if (evento.pointerType === 'touch') return;
    const superficie = evento.target.closest?.(SUPERFICIES_CON_BRILLO);
    if (!superficie) return;
    const caja = superficie.getBoundingClientRect();
    superficie.style.setProperty('--mx', `${evento.clientX - caja.left}px`);
    superficie.style.setProperty('--my', `${evento.clientY - caja.top}px`);
}, { passive: true });

// La refracción con filtro SVG solo funciona en navegadores basados en Chromium; el resto queda con el desenfoque común.
(function detectarRefraccion() {
    const esChromium = !!navigator.userAgentData?.brands?.some(b => /Chromium/i.test(b.brand));
    if (esChromium && CSS.supports('backdrop-filter', 'url(#vidrio-liquido) blur(1px)')) {
        document.documentElement.classList.add('vidrio-refraccion');
    }
})();

// ---- Burbuja verde del dock: se desliza hasta la sección activa ----
let burbujaIniciada = false;
let burbujaPendiente = 0;

function moverBurbujaDock() {
    const dock = document.querySelector('.dock');
    const burbuja = dock?.querySelector('.dock-burbuja');
    if (!burbuja) return;
    const activo = dock.querySelector('.dock-item.active[data-panel]');
    if (!activo || activo.offsetParent === null || activo.offsetWidth === 0) {
        burbuja.style.opacity = '0';
        dock.classList.remove('con-burbuja');
        return;
    }

    // La primera vez aparece en su lugar; después se desliza.
    const primeraVez = burbuja.style.opacity !== '1';
    if (primeraVez) burbuja.classList.add('sin-transicion');
    // Al cambiar de sección la burbuja se estira como una gota y vuelve a su forma.
    if (!primeraVez && burbuja.dataset.panel !== activo.dataset.panel) {
        burbuja.classList.remove('estirandose');
        void burbuja.offsetWidth;
        burbuja.classList.add('estirandose');
    }
    burbuja.dataset.panel = activo.dataset.panel;
    burbuja.style.width = `${activo.offsetWidth}px`;
    burbuja.style.height = `${activo.offsetHeight}px`;
    burbuja.style.transform = `translate(${activo.offsetLeft}px, ${activo.offsetTop}px)`;
    burbuja.style.opacity = '1';
    dock.classList.add('con-burbuja');
    if (primeraVez) {
        void burbuja.offsetWidth;
        burbuja.classList.remove('sin-transicion');
    }
}

// Los botones cambian de ancho mientras se abre el nombre de la sección: la burbuja los sigue.
function iniciarBurbujaDock() {
    if (burbujaIniciada) return;
    const dock = document.querySelector('.dock');
    if (!dock || typeof ResizeObserver === 'undefined') return;
    burbujaIniciada = true;
    const programar = () => {
        cancelAnimationFrame(burbujaPendiente);
        burbujaPendiente = requestAnimationFrame(moverBurbujaDock);
    };
    const observador = new ResizeObserver(programar);
    observador.observe(dock);
    dock.querySelectorAll('.dock-item').forEach(item => observador.observe(item));
    window.addEventListener('resize', programar);
}

window.abrirMenuMas = function() {
    const hoja = document.getElementById('hoja-mas');
    hoja.classList.add('abierta');
    hoja.setAttribute('aria-hidden', 'false');
    hoja.querySelector('.hoja-mas-item')?.focus();
};

window.cerrarMenuMas = function() {
    const hoja = document.getElementById('hoja-mas');
    if (!hoja?.classList.contains('abierta')) return;
    hoja.classList.remove('abierta');
    hoja.setAttribute('aria-hidden', 'true');
};

window.irAPanel = function(panelId) {
    window.cerrarMenuMas();
    window.mostrarPanel(panelId);
};

/**
 * Caches frequently used DOM elements. Should be called after DOMContentLoaded.
 */
export function cacheDOMElements() {
    state.elements.inventarioTableBody = document.getElementById('tabla-inventario-body');
    state.elements.buscador = document.getElementById('buscador');
    state.elements.footerTabla = document.getElementById('footer-tabla');
    state.elements.modalArticulo = document.getElementById('modalArticulo');
    state.elements.modalArticuloLabel = document.getElementById('modalArticuloLabel');
    state.elements.formularioArticulo = document.getElementById('formularioArticulo');
    state.elements.idArticuloInput = document.getElementById('idArticulo');
    state.elements.nombreArticuloInput = document.getElementById('nombreArticulo');
    state.elements.descripcionInput = document.getElementById('descripcion');
    state.elements.categoriaSelect = document.getElementById('categoria');
    state.elements.cantidadActualInputGroup = document.getElementById('cantidadActualInputGroup');
    state.elements.cantidadActualInput = document.getElementById('cantidadActual');
    state.elements.stockMinimoInput = document.getElementById('stockMinimo');
    state.elements.idProveedorArticuloSelect = document.getElementById('idProveedorArticulo');
    state.elements.unidadMedidaSelect = document.getElementById('unidadMedida');
    state.elements.modalHistorial = document.getElementById('modalHistorial');
    state.elements.historialNombreArticulo = document.getElementById('historialNombreArticulo');
    state.elements.tablaHistorialBody = document.getElementById('tabla-historial-body');
    state.elements.alertaStockBajo = document.getElementById('alerta-stock-bajo');
    state.elements.listaProveedoresContainer = document.getElementById('lista-proveedores');
    state.elements.modalProveedor = document.getElementById('modalProveedor');
    state.elements.modalProveedorLabel = document.getElementById('modalProveedorLabel');
    state.elements.formularioProveedor = document.getElementById('formularioProveedor');
    state.elements.idProveedorInput = document.getElementById('idProveedor');
    state.elements.nombreProveedorInput = document.getElementById('nombreProveedor');
    state.elements.descripcionProveedorInput = document.getElementById('descripcionProveedor');
    state.elements.direccionProveedorInput = document.getElementById('direccionProveedor');
    state.elements.cuitProveedorInput = document.getElementById('cuitProveedor');
    state.elements.emailProveedorInput = document.getElementById('emailProveedor');
    state.elements.telefonoProveedorInput = document.getElementById('telefonoProveedor');
    state.elements.modalContacto = document.getElementById('modalContacto');
    state.elements.modalContactoLabel = document.getElementById('modalContactoLabel');
    state.elements.formularioContacto = document.getElementById('formularioContacto');
    state.elements.idContactoInput = document.getElementById('idContacto');
    state.elements.idProveedorContactoInput = document.getElementById('idProveedorContacto');
    state.elements.nombreContactoInput = document.getElementById('nombreContacto');
    state.elements.rolContactoSelect = document.getElementById('rolContacto');
    state.elements.emailContactoInput = document.getElementById('emailContacto');
    state.elements.telefonoContactoInput = document.getElementById('telefonoContacto');
    state.elements.providerCard = document.getElementById('providerCard');
    state.elements.searchToggleButton = document.getElementById('searchToggleButton');
    state.elements.navbarSearchSection = document.getElementById('navbarSearchSection');
    state.elements.themeToggle = document.getElementById('themeToggle');
    state.elements.themeToggleHotspot = document.getElementById('themeToggleHotspot');

    // Config elements
    state.elements.inputCategoria = document.getElementById('inputCategoria');
    state.elements.listaCategorias = document.getElementById('listaCategorias');
    state.elements.inputUnidadMedida = document.getElementById('inputUnidadMedida');
    state.elements.listaUnidadesMedida = document.getElementById('listaUnidadesMedida');
    state.elements.inputRol = document.getElementById('inputRol');
    state.elements.listaRoles = document.getElementById('listaRoles');
    state.elements.inputLocalidad = document.getElementById('inputLocalidad');
    state.elements.listaLocalidades = document.getElementById('listaLocalidades');
    state.elements.inputProveedorPlastico = document.getElementById('inputProveedorPlastico');
    state.elements.listaProveedoresPlastico = document.getElementById('listaProveedoresPlastico');

    // Search filter element
    state.elements.searchFilterSelect = document.getElementById('searchFilterSelect');
    state.elements.panelContactos = document.getElementById('panel-contactos');
    state.elements.listaComisionistasContainer = document.getElementById('lista-comisionistas');
    state.elements.modalComisionista = document.getElementById('modalComisionista');
    state.elements.modalComisionistaLabel = document.getElementById('modalComisionistaLabel');
    state.elements.formularioComisionista = document.getElementById('formularioComisionista');
    state.elements.idComisionistaInput = document.getElementById('idComisionista');
    state.elements.nombreComisionistaInput = document.getElementById('nombreComisionista');
    state.elements.telefonoComisionistaInput = document.getElementById('telefonoComisionista');
    state.elements.localidadesCheckboxes = document.getElementById('localidadesCheckboxes');

    // Compras panel elements
    state.elements.comprasTableBody = document.getElementById('tabla-compras-body');
    state.elements.footerCompras = document.getElementById('footer-compras');

    // Pagos panel elements
    state.elements.pagosPendientesTableBody = document.getElementById('tabla-pagos-pendientes-body');
    state.elements.footerPagosPendientes = document.getElementById('footer-pagos-pendientes');
    state.elements.pagosHistorialTableBody = document.getElementById('tabla-pagos-historial-body');
    state.elements.footerPagosHistorial = document.getElementById('footer-pagos-historial');
    state.elements.modalNuevoPagoPlastico = document.getElementById('modalNuevoPagoPlastico');
    state.elements.formularioNuevoPagoPlastico = document.getElementById('formularioNuevoPagoPlastico');
    state.elements.proveedorPlasticoPagoSelect = document.getElementById('proveedorPlasticoPago');
    state.elements.kilosTotalesInput = document.getElementById('kilosTotalesInput');
    state.elements.pagosPendientesTableTfoot = document.getElementById('tabla-pagos-pendientes-tfoot');
    state.elements.tablaMonthlyKilosBody = document.getElementById('tabla-monthly-kilos-body');

    // Pagos chart
    state.elements.pagosKilosChartContainer = document.getElementById('pagosKilosChart');

    // Dashboard elements
    state.elements.dashboardPagosPendientes = document.getElementById('dashboard-pagos-pendientes');
    state.elements.dashboardArticulosComprar = document.getElementById('dashboard-articulos-comprar');
    state.elements.dashboardKilosComprados = document.getElementById('dashboard-kilos-comprados');
    state.elements.dashboardArticulosFaltantes = document.getElementById('dashboard-articulos-faltantes');
    state.elements.dashboardClock = document.getElementById('dashboard-clock');
    state.elements.dashboardTemp = document.getElementById('dashboard-temp');
    state.elements.dashboardNovedadesCount = document.getElementById('dashboard-novedades-count');
    state.elements.dashboardNovedadesList = document.getElementById('dashboard-novedades-list');
    state.elements.dashboardNovedadesFecha = document.getElementById('dashboard-novedades-fecha');

    // Mensaje de inicio
    state.elements.inicioMensaje = document.getElementById('inicio-mensaje');

    // Faltantes elements
    state.elements.faltantesTableBody = document.getElementById('tabla-faltantes-body');
    state.elements.footerFaltantes = document.getElementById('footer-faltantes');
    state.elements.modalFaltante = document.getElementById('modalFaltante');
    state.elements.modalFaltanteLabel = document.getElementById('modalFaltanteLabel');
    state.elements.formularioFaltante = document.getElementById('formularioFaltante');
    state.elements.idFaltanteInput = document.getElementById('idFaltante');
    state.elements.codigoFaltanteInput = document.getElementById('codigoFaltante');
    state.elements.medidaFaltanteInput = document.getElementById('medidaFaltante');
    state.elements.cantidadFaltanteInput = document.getElementById('cantidadFaltante');

    // Version Info Modal elements
    state.elements.modalVersionInfo = document.getElementById('modalVersionInfo');
    state.elements.modalVersionInfoBody = state.elements.modalVersionInfo ? state.elements.modalVersionInfo.querySelector('.modal-body') : null;
}

const DURACION_SALUDO_MS = 1800;
const DURACION_SALIDA_MENSAJE_MS = 900;

/** Saca del esqueleto un bloque del dashboard cuando ya tiene sus datos. */
export function marcarBloqueListo(bloque) {
    const el = document.querySelector(`[data-esqueleto="${bloque}"].esqueleto`);
    if (!el) return;
    el.classList.remove('esqueleto');
    el.classList.add('esqueleto-revelado');
    panelHandlers['comprobarInicio']?.();
}

function cambiarMensajeInicio(texto) {
    const el = state.elements.inicioMensaje;
    if (!el) return;
    el.classList.remove('text-enter');
    void el.offsetWidth;
    el.classList.add('text-exit');
    setTimeout(() => {
        el.textContent = texto;
        el.classList.remove('text-exit');
        void el.offsetWidth;
        el.classList.add('text-enter');
    }, 340);
}

/** Muestra los mensajes de carga mientras el dashboard está en esqueleto. */
export function mostrarEsqueletoInicio() {
    const el = state.elements.inicioMensaje;
    if (!el) return;

    const textos = state.loadingTexts;
    let indice = Math.floor(Math.random() * textos.length);
    el.textContent = textos[indice];
    el.classList.add('text-enter');
    state.textInterval = setInterval(() => {
        indice = (indice + 1) % textos.length;
        cambiarMensajeInicio(textos[indice]);
    }, 2000);
}

/** Con los datos listos, quita el esqueleto, muestra el saludo del día y lo retira con una salida suave. */
export function finalizarEsqueletoInicio() {
    clearInterval(state.textInterval);

    const ahora = new Date();
    const dia = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][ahora.getDay()];
    const diaMayuscula = dia.charAt(0).toUpperCase() + dia.slice(1);
    const saludoHora = ahora.getHours() < 12 ? 'Buen día' : ahora.getHours() < 20 ? 'Buenas tardes' : 'Buenas noches';
    const saludos = [
        `¡Ey, feliz ${dia}!`,
        `¡Hola! Feliz ${dia}`,
        `¡Feliz ${dia}!`,
        `¡Buen ${dia}!`,
        `¡${diaMayuscula} con todo!`,
        `¡Que sea un gran ${dia}!`,
        `¡Buenas, feliz ${dia}!`,
        `¡Arrancamos este ${dia}!`,
        `¡Vamos que este ${dia} sale redondo!`,
        `¡A ponerle ganas a este ${dia}!`,
        `¡Hola, equipo! Feliz ${dia}`,
        `¡Este ${dia} pinta bien!`,
        `¡${diaMayuscula} de los buenos!`,
        `¡${saludoHora}! Feliz ${dia}`,
        `¡${saludoHora}, equipo!`
    ];

    cambiarMensajeInicio(saludos[Math.floor(Math.random() * saludos.length)]);
    document.body.classList.remove('app-cargando');
    window.mostrarPanel('dashboard');

    setTimeout(() => {
        const el = state.elements.inicioMensaje;
        if (!el) return;
        el.classList.remove('text-enter');
        el.classList.add('inicio-salida');
        setTimeout(() => el.remove(), DURACION_SALIDA_MENSAJE_MS);
    }, DURACION_SALUDO_MS);
}

/** Abre o cierra el buscador; al cerrarlo se limpia el filtro de la ventana actual. */
function applyNavbarState() {
    const caja = state.elements.navbarSearchSection;
    const boton = state.elements.searchToggleButton;
    const campo = state.elements.buscador;
    if (!caja || !boton || !campo) return;

    caja.classList.toggle('abierto', state.isSearchMode);
    boton.innerHTML = state.isSearchMode ? '<i class="bi bi-x-lg"></i>' : '<i class="bi bi-search"></i>';
    boton.setAttribute('aria-label', state.isSearchMode ? 'Cerrar búsqueda' : 'Buscar');
    boton.setAttribute('aria-expanded', String(state.isSearchMode));

    if (state.isSearchMode) {
        campo.focus();
    } else if (campo.value) {
        campo.value = '';
        panelHandlers[state.currentActivePanel]?.();
    }
}

/**
 * Updates the options in the search filter select element based on the active panel.
 */
function updateSearchFilterOptions(panelId) {
    const select = state.elements.searchFilterSelect;
    if (!select) return;

    select.innerHTML = '';
    // La lista desplegable de productos solo la usa Producción (la vuelve a poner al dibujarse).
    if (state.elements.buscador) {
        state.elements.buscador.removeAttribute('list');
        state.elements.buscador.placeholder = 'Buscar...';
    }

    if (panelId === 'insumos') {
        if (state.activeInsumosTab === 'inventario') {
            select.innerHTML += '<option value="nombre">Nombre</option>';
            select.innerHTML += '<option value="categoria">Categoría</option>';
            select.innerHTML += '<option value="descripcion">Descripción</option>';
            state.currentSearchFilter = 'nombre';
        } else if (state.activeInsumosTab === 'compras') {
            select.innerHTML += '<option value="nombreArticulo">Artículo</option>';
            select.innerHTML += '<option value="proveedorArticulo">Proveedor</option>';
            state.currentSearchFilter = 'nombreArticulo';
        } else {
            select.innerHTML += '<option value="nombreAnalisis">Artículo</option>';
            state.currentSearchFilter = 'nombreAnalisis';
        }
    } else if (panelId === 'contactos') {
        if (state.activeContactosTab === 'proveedores') {
            select.innerHTML += '<option value="nombreProveedor">Proveedor</option>';
            select.innerHTML += '<option value="nombreContacto">Contacto</option>';
            select.innerHTML += '<option value="descripcionProveedor">Descripción</option>';
            select.innerHTML += '<option value="direccionProveedor">Dirección</option>';
            state.currentSearchFilter = 'nombreProveedor';
        } else {
            select.innerHTML += '<option value="nombreComisionista">Nombre</option>';
            select.innerHTML += '<option value="localidadComisionista">Localidad</option>';
            state.currentSearchFilter = 'nombreComisionista';
        }
    } else if (panelId === 'bobinas') {
        select.innerHTML += '<option value="nombreBobina">Artículo</option>';
        select.innerHTML += '<option value="materialBobina">Material</option>';
        state.currentSearchFilter = 'nombreBobina';
    } else if (panelId === 'faltantes') {
        select.innerHTML += '<option value="codigoFaltante">Código</option>';
        select.innerHTML += '<option value="medidaFaltante">Medida</option>';
        state.currentSearchFilter = 'codigoFaltante';
    } else if (panelId === 'pagos') {
        select.innerHTML += '<option value="proveedorPlasticoPago">Proveedor</option>';
        state.currentSearchFilter = 'proveedorPlasticoPago';
    } else if (panelId === 'horarios') {
        select.innerHTML += '<option value="nombreOperario">Operario</option>';
        select.innerHTML += '<option value="puestoOperario">Puesto</option>';
        state.currentSearchFilter = 'nombreOperario';
    } else if (panelId === 'produccion') {
        select.innerHTML += '<option value="codigoMedida">Código o medida</option>';
        state.currentSearchFilter = 'codigoMedida';
        if (state.elements.buscador) state.elements.buscador.placeholder = 'Código o medida (ej: 1045 o 45x60)';
    } else if (panelId === 'termos') {
        select.innerHTML += '<option value="none">Sin filtro</option>';
        state.currentSearchFilter = 'none';
    } else if (panelId === 'dashboard') {
        select.innerHTML += '<option value="none">Sin filtro</option>';
        state.currentSearchFilter = 'none';
    }
    select.value = state.currentSearchFilter;
}

/**
 * Displays the specified panel and updates the active navigation link.
 */
window.mostrarPanel = function(panelId, event) {
    if (event && event.detail === 0) return;

    // Cada rol ve solo sus secciones: si pide otra, va a la primera que tiene permitida.
    if (typeof window.puedeVerPanel === 'function' && !window.puedeVerPanel(panelId)) {
        panelId = window.panelInicialPermitido();
    }

    state.currentActivePanel = panelId;

    document.getElementById('panel-dashboard').style.display = 'none';
    document.getElementById('panel-insumos').style.display = 'none';
    document.getElementById('panel-contactos').style.display = 'none';
    document.getElementById('panel-bobinas').style.display = 'none';
    document.getElementById('panel-faltantes').style.display = 'none';
    document.getElementById('panel-pagos').style.display = 'none';
    document.getElementById('panel-control').style.display = 'none';
    const panelHorarios = document.getElementById('panel-horarios');
    if (panelHorarios) panelHorarios.style.display = 'none';
    document.getElementById('panel-termos').style.display = 'none';
    const panelProduccion = document.getElementById('panel-produccion');
    if (panelProduccion) panelProduccion.style.display = 'none';
    document.getElementById('panel-configuracion').style.display = 'none';
    // Hide bobinas cart bar when leaving the panel
    const bCartBar = document.getElementById('bobinas-cart-bar');
    const bCartDetails = document.getElementById('bobinas-cart-details');
    if (bCartBar && panelId !== 'bobinas') bCartBar.style.display = 'none';
    if (bCartDetails) bCartDetails.style.display = 'none';

    marcarSeccionActiva(panelId);

    updateSearchFilterOptions(panelId);
    // Se limpia antes de dibujar: un texto previo no debe filtrar la lista al abrir el panel.
    if (state.elements.buscador) state.elements.buscador.value = '';

    if (panelId === 'dashboard') {
        document.getElementById('panel-dashboard').style.display = 'block';
        if (document.getElementById('nav-dashboard')) document.getElementById('nav-dashboard').classList.add('active');
        panelHandlers['dashboard']?.();
    } else if (panelId === 'insumos') {
        document.getElementById('panel-insumos').style.display = 'block';
        if (document.getElementById('nav-insumos')) document.getElementById('nav-insumos').classList.add('active');
        panelHandlers['insumos']?.();
    } else if (panelId === 'contactos') {
        document.getElementById('panel-contactos').style.display = 'block';
        if (document.getElementById('nav-contactos')) document.getElementById('nav-contactos').classList.add('active');
        panelHandlers['contactos']?.();
    } else if (panelId === 'bobinas') {
        document.getElementById('panel-bobinas').style.display = 'block';
        if (document.getElementById('nav-bobinas')) document.getElementById('nav-bobinas').classList.add('active');
        panelHandlers['bobinas']?.();
    } else if (panelId === 'faltantes') {
        document.getElementById('panel-faltantes').style.display = 'block';
        if (document.getElementById('nav-faltantes')) document.getElementById('nav-faltantes').classList.add('active');
        panelHandlers['faltantes']?.();
    } else if (panelId === 'pagos') {
        document.getElementById('panel-pagos').style.display = 'block';
        if (document.getElementById('nav-pagos')) document.getElementById('nav-pagos').classList.add('active');
        panelHandlers['pagos']?.();
    } else if (panelId === 'control') {
        document.getElementById('panel-control').style.display = 'block';
        if (document.getElementById('nav-control')) document.getElementById('nav-control').classList.add('active');
        panelHandlers['control']?.();
    } else if (panelId === 'horarios') {
        if (panelHorarios) panelHorarios.style.display = 'block';
        if (document.getElementById('nav-horarios')) document.getElementById('nav-horarios').classList.add('active');
        panelHandlers['horarios']?.();
    } else if (panelId === 'termos') {
        document.getElementById('panel-termos').style.display = 'block';
        if (document.getElementById('nav-termos')) document.getElementById('nav-termos').classList.add('active');
        panelHandlers['termos']?.();
    } else if (panelId === 'produccion') {
        if (panelProduccion) panelProduccion.style.display = 'block';
        panelHandlers['produccion']?.();
    } else if (panelId === 'configuracion') {
        document.getElementById('panel-configuracion').style.display = 'block';
        if (document.getElementById('nav-configuracion')) document.getElementById('nav-configuracion').classList.add('active');
    }

    state.currentActivePanel = panelId;
    if (state.elements.buscador) {
        state.elements.buscador.value = '';
    }
}

function actualizarTextoTema() {
    const texto = document.getElementById('menu-hora-tema-texto');
    if (texto) texto.textContent = document.body.classList.contains('light-mode') ? 'Tema oscuro' : 'Tema claro';
}

window.alternarTema = function() {
    const claro = document.body.classList.toggle('light-mode');
    try { localStorage.setItem('theme', claro ? 'light' : 'dark'); } catch (e) { /* sin almacenamiento */ }
    actualizarTextoTema();
};

export function setupUIListeners() {
    // Corner buttons (theme toggle + config)
    const configToggleEl = document.getElementById('configToggle');
    let hideThemeToggleTimeout;

    const showThemeToggle = () => {
        clearTimeout(hideThemeToggleTimeout);
        if (state.elements.themeToggle) state.elements.themeToggle.classList.add('show');
        if (configToggleEl) configToggleEl.classList.add('show');
    };

    const hideThemeToggle = () => {
        hideThemeToggleTimeout = setTimeout(() => {
            if (state.elements.themeToggle) state.elements.themeToggle.classList.remove('show');
            if (configToggleEl) configToggleEl.classList.remove('show');
        }, 200);
    };

    if (state.elements.themeToggleHotspot) state.elements.themeToggleHotspot.addEventListener('mouseenter', showThemeToggle);
    if (state.elements.themeToggleHotspot) state.elements.themeToggleHotspot.addEventListener('mouseleave', hideThemeToggle);
    if (state.elements.themeToggle) state.elements.themeToggle.addEventListener('mouseenter', showThemeToggle);
    if (state.elements.themeToggle) state.elements.themeToggle.addEventListener('mouseleave', hideThemeToggle);
    if (configToggleEl) configToggleEl.addEventListener('mouseenter', showThemeToggle);
    if (configToggleEl) configToggleEl.addEventListener('mouseleave', hideThemeToggle);

    if (state.elements.themeToggle) {
        state.elements.themeToggle.addEventListener('click', () => window.alternarTema());
    }

    // Apply saved theme on load
    let savedTheme = null;
    try { savedTheme = localStorage.getItem('theme'); } catch (e) { /* sin almacenamiento */ }
    document.body.classList.toggle('light-mode', savedTheme === 'light');
    actualizarTextoTema();

    // Search input event listener
    if (state.elements.buscador) {
        state.elements.buscador.addEventListener('input', () => {
            panelHandlers[state.currentActivePanel]?.();
        });
    }

    // Search filter select event listener
    if (state.elements.searchFilterSelect) {
        state.elements.searchFilterSelect.addEventListener('change', () => {
            state.currentSearchFilter = state.elements.searchFilterSelect.value;
            panelHandlers[state.currentActivePanel]?.();
        });
    }

    // Buscador desplegable y teclado: Escape cierra el buscador o la hoja "Más"
    applyNavbarState();
    if (state.elements.searchToggleButton) {
        state.elements.searchToggleButton.addEventListener('click', () => {
            state.isSearchMode = !state.isSearchMode;
            applyNavbarState();
        });
    }
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (document.getElementById('hoja-mas')?.classList.contains('abierta')) {
            window.cerrarMenuMas();
        } else if (state.isSearchMode) {
            state.isSearchMode = false;
            applyNavbarState();
        }
    });

    // Add event listener for Comisionista modal
    if (state.elements.modalComisionista) {
        state.elements.modalComisionista.addEventListener('hidden.bs.modal', function () {
            console.log("Evento 'hidden.bs.modal' del Modal Comisionista disparado por Bootstrap.");
        });
        state.elements.modalComisionista.addEventListener('show.bs.modal', function () {
            console.log("Evento 'show.bs.modal' del Modal Comisionista disparado por Bootstrap.");
        });
    }

    // Resize observer for the pagos chart
    if (state.elements.pagosKilosChartContainer) {
        new ResizeObserver(entries => {
            for (let entry of entries) {
                if (entry.target.id === 'pagosKilosChart') {
                    panelHandlers['renderPagosKilosChart']?.();
                }
            }
        }).observe(state.elements.pagosKilosChartContainer);
    }
}

window.switchInsumosTab = function(tab) {
    state.activeInsumosTab = tab;

    document.getElementById('tab-btn-inventario').classList.toggle('active', tab === 'inventario');
    document.getElementById('tab-btn-compras').classList.toggle('active', tab === 'compras');
    document.getElementById('tab-btn-analisis').classList.toggle('active', tab === 'analisis');

    document.getElementById('insumos-section-inventario').style.display = tab === 'inventario' ? '' : 'none';
    document.getElementById('insumos-section-compras').style.display = tab === 'compras' ? '' : 'none';
    document.getElementById('insumos-section-analisis').style.display = tab === 'analisis' ? '' : 'none';

    document.getElementById('insumos-nuevo-articulo').style.display = tab === 'inventario' ? '' : 'none';
    document.getElementById('insumos-pdf-compras').style.display = tab === 'compras' ? '' : 'none';
    document.getElementById('insumos-btn-actualizar').style.display = tab === 'analisis' ? '' : 'none';

    updateSearchFilterOptions('insumos');
    if (state.elements.buscador) state.elements.buscador.value = '';

    panelHandlers['insumos']?.();
};

window.switchContactosTab = function(tab) {
    state.activeContactosTab = tab;

    // Actualizar botones de pestaña
    document.getElementById('tab-btn-proveedores').classList.toggle('active', tab === 'proveedores');
    document.getElementById('tab-btn-comisionistas').classList.toggle('active', tab === 'comisionistas');

    // Mostrar/ocultar secciones
    document.getElementById('contactos-section-proveedores').style.display = tab === 'proveedores' ? '' : 'none';
    document.getElementById('contactos-section-comisionistas').style.display = tab === 'comisionistas' ? '' : 'none';

    // Mostrar/ocultar botón nuevo
    document.getElementById('contactos-nuevo-proveedor').style.display = tab === 'proveedores' ? '' : 'none';
    document.getElementById('contactos-nuevo-comisionista').style.display = tab === 'comisionistas' ? '' : 'none';

    // Actualizar filtros de búsqueda y limpiar buscador
    updateSearchFilterOptions('contactos');
    if (state.elements.buscador) state.elements.buscador.value = '';

    // Re-renderizar la sección activa
    panelHandlers['contactos']?.();
};
