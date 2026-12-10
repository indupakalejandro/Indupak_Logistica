// js/produccion.js — Panel Producción: análisis de lo cargado en produccion.html.
//
// Cada registro es un trabajo terminado. Las horas de cada trabajo:
//  · Trabajos nuevos: el operario lo abre y lo cierra en la web de carga → desde el inicio hasta el fin.
//  · Registros viejos (antes de abrir/cerrar): desde el registro anterior de la misma máquina o,
//    si es el primero del turno, desde la entrada fichada del operario en el Control Horario.
//  Los descansos fichados que caen en el medio se descuentan o no, según el interruptor "Descontar descansos".
// Peso por unidad (g) = ancho(cm) × largo(cm) × espesor(micrones) × densidad 0,92 × 0,0002.
import { state } from './state.js';
import { getUserCollection, doc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch } from './firebase.js';
import { showNotification, showAlert, showConfirm } from './ui.js';
import { mostrarBolsa } from './bolsa3d.js';

const DENSIDAD = 0.92;
const MAX_MINUTOS_TRABAJO = 14 * 60;      // más que esto no es un trabajo: no se usa para las horas
const MAX_HUECO_SIN_FICHADA_MIN = 6 * 60; // sin fichada, el registro anterior de la máquina vale si está a menos de esto
const TURNOS_POR_DEFECTO = [{ nombre: 'Mañana', entrada: '06:00' }, { nombre: 'Tarde', entrada: '14:00' }, { nombre: 'Noche', entrada: '22:00' }];
const COLORES = ['#4da3ff', '#ff9f43', '#b48cff', '#2ed3c6', '#ff6b9a', '#ffd166', '#7bd88f'];

let registros = [];          // documentos de la colección produccion
let trabajos = [];           // registros con horas calculadas
let enCurso = [];            // trabajos abiertos o detenidos ahora (produccionEnCurso)
let relojEnCurso = null;
let turnosConfig = TURNOS_POR_DEFECTO;
let configCarga = { operarios: [], maquinas: [], umbrales: { verde: 95, amarillo: 85 } };
// Productos (colección produccionMedidas: medida, nombre y objetivo de cada código).
let productosDocs = new Map();
let productosLeidos = false;
let objetivosCalc = new Map();   // código -> { uh, modo: 'A'|'M', ref } objetivo vigente hoy
const HORAS_TURNO = 8;
let vista = localStorage.getItem('prodVista') === 'trabajos' ? 'trabajos' : 'general';
let perfilAbierto = null;        // código del producto abierto en la vista Productos
const ordenes = {
    productos: { campo: 'ultimo', asc: false },
    trabajos: { campo: 'inicio', asc: false },
    perfOp: { campo: 'uh', asc: false },
    perfMaq: { campo: 'uh', asc: false },
    perfHist: { campo: 'inicio', asc: false },
};
let escuchando = false, cargado = false, iniciado = false;
let graficos = {};
let orden = { campo: 'uh', asc: false };
let grupoAbierto = null;
let temporizadorRender = null;

const $ = id => document.getElementById(id);
const dos = n => String(n).padStart(2, '0');
const isoDe = d => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n, dec = 0) => Number.isFinite(n) ? n.toLocaleString('es-AR', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : '—';
const aMin = hhmm => { const [h, m] = String(hhmm || '').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const modulo = (a, b) => ((a % b) + b) % b;
const normalizar = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const esAdmin = () => state.usuario?.rol === 'admin';
const colorMaquina = maq => {
    const i = configCarga.maquinas.indexOf(maq);
    return COLORES[(i >= 0 ? i : maquinasPresentes().indexOf(maq) + configCarga.maquinas.length) % COLORES.length];
};
const maquinasPresentes = () => [...new Set([...configCarga.maquinas, ...registros.map(r => r.maquina).filter(Boolean)])];
const nombreTurnos = () => turnosConfig.map(t => t.nombre);

function medidaDe(r) {
    if ([r.ancho, r.largo, r.espesor].every(v => typeof v === 'number' && v > 0)) return { ancho: r.ancho, largo: r.largo, espesor: r.espesor };
    const p = String(r.medida || '').split(/\s*[x×*]\s*/i).map(t => Number(String(t).replace(',', '.')));
    return p.length === 3 && p.every(n => Number.isFinite(n) && n > 0) ? { ancho: p[0], largo: p[1], espesor: p[2] } : null;
}
const textoMedida = m => m ? `${num(m.ancho, m.ancho % 1 ? 1 : 0)}×${num(m.largo, m.largo % 1 ? 1 : 0)}×${num(m.espesor, m.espesor % 1 ? 1 : 0)}` : '—';
const claveMedida = m => m ? `${m.ancho}x${m.largo}x${m.espesor}` : '';
const gramosPorUnidad = m => m ? m.ancho * m.largo * m.espesor * DENSIDAD * 0.0002 : 0;

// ---------- Turnos (los del Control Horario) ----------
function turnoPorHora(hhmm) {
    const minutos = aMin(hhmm);
    const ordenados = [...turnosConfig].sort((a, b) => aMin(a.entrada) - aMin(b.entrada));
    // El turno es el último que empezó (contando desde 1 h antes, por quien llega temprano).
    let elegido = ordenados[ordenados.length - 1];
    for (const t of ordenados) if (minutos >= aMin(t.entrada) - 60) elegido = t;
    return elegido;
}
// Turno que empieza a la noche y termina al otro día: lo cargado después de medianoche es de la jornada anterior.
function jornadaDeHora(fechaISO, hhmm) {
    const turno = turnoPorHora(hhmm);
    const cruzaMedianoche = aMin(turno.entrada) >= 18 * 60;
    if (cruzaMedianoche && aMin(hhmm) < 12 * 60) {
        const d = new Date(`${fechaISO}T12:00:00`); d.setDate(d.getDate() - 1);
        return { turno: turno.nombre, fecha: isoDe(d) };
    }
    return { turno: turno.nombre, fecha: fechaISO };
}

// ---------- Fichadas del Control Horario ----------
function fichadasPorOperario() {
    const porId = new Map();
    for (const a of state.asistenciaData || []) {
        if (!a.operarioId || !a.entrada || !a.fecha) continue;
        let entradaMs = Number(a.entradaTs) || 0;
        if (!entradaMs) {
            const d = new Date(`${a.fecha}T${a.entrada}:00`);
            // Entrada de madrugada en un turno de noche: es del día siguiente a la jornada.
            const t = TURNOS_POR_DEFECTO.concat(turnosConfig).find(x => x.nombre === a.turno);
            if (t && aMin(t.entrada) >= 18 * 60 && aMin(a.entrada) < 12 * 60) d.setDate(d.getDate() + 1);
            entradaMs = d.getTime();
        }
        if (!Number.isFinite(entradaMs)) continue;
        const enMs = hhmm => entradaMs + modulo(aMin(hhmm) - aMin(a.entrada), 1440) * 60000;
        const salida = a.salidaMarcada || '';
        const finMs = salida ? enMs(salida) : entradaMs + 16 * 3600000;
        const descansos = (Array.isArray(a.descansos) ? a.descansos : [])
            .filter(d => d.inicio)
            .map(d => ({ desde: enMs(d.inicio), hasta: d.fin ? enMs(d.fin) : enMs(d.inicio) + 30 * 60000 }));
        if (!porId.has(a.operarioId)) porId.set(a.operarioId, []);
        porId.get(a.operarioId).push({ entradaMs, finMs, descansos, turno: a.turno || '', fecha: a.fecha });
    }
    return porId;
}

function idDeOperario(r, porNombre) {
    if (r.operarioId) return r.operarioId;
    return porNombre.get(normalizar(r.operario)) || null;
}

// ---------- Cálculo de horas de cada trabajo ----------
const msDe = v => v && typeof v.toMillis === 'function' ? v.toMillis() : (Number.isFinite(v?.seconds) ? v.seconds * 1000 : null);
const descontarDescansos = () => $('prod-descanso')?.checked !== false;

function calcularTrabajos() {
    const descontar = descontarDescansos();
    const fichadas = fichadasPorOperario();
    const porNombre = new Map((state.operariosData || []).map(o => [normalizar(o.nombre), o.id]));
    const lista = registros
        .map(r => {
            // Trabajo abierto y cerrado en la carga: tiene inicio y fin exactos. Si no, la hora es la del final.
            const iniMs = msDe(r.inicio), finMs = msDe(r.fin);
            const conInicio = Number.isFinite(iniMs) && Number.isFinite(finMs);
            const ms = conInicio ? finMs : new Date(`${r.fechaISO}T${r.hora || '00:00:00'}`).getTime();
            return { ...r, ms, iniMs: conInicio ? iniMs : null, m: medidaDe(r) };
        })
        .filter(r => Number.isFinite(r.ms))
        .sort((a, b) => a.ms - b.ms);

    const ultimoPorMaquina = new Map();
    for (const r of lista) {
        const opId = idDeOperario(r, porNombre);
        const deOperario = fichadas.get(opId) || [];
        let fichada, inicio = null, fuente = '';
        if (r.iniMs !== null) {
            inicio = r.iniMs; fuente = 'medido';
            fichada = deOperario.find(f => r.iniMs <= f.finMs + 30 * 60000 && r.ms >= f.entradaMs - 60 * 60000) || null;
        } else {
            fichada = deOperario.find(f => r.ms >= f.entradaMs && r.ms <= f.finMs + 30 * 60000) || null;
            const anterior = ultimoPorMaquina.get(r.maquina);
            if (fichada) {
                if (anterior !== undefined && anterior >= fichada.entradaMs) { inicio = anterior; fuente = 'anterior'; }
                else { inicio = fichada.entradaMs; fuente = 'entrada'; }
            } else if (anterior !== undefined && r.ms - anterior <= MAX_HUECO_SIN_FICHADA_MIN * 60000) {
                const jAnt = jornadaDeHora(isoDe(new Date(anterior)), new Date(anterior).toTimeString().slice(0, 5));
                const jAct = jornadaDeHora(r.fechaISO, r.hora);
                if (jAnt.turno === jAct.turno && jAnt.fecha === jAct.fecha) { inicio = anterior; fuente = 'anterior'; }
            }
        }
        let minutos = null, minutosDescanso = 0, minutosObj = null;
        if (inicio !== null) {
            if (fichada) {
                for (const d of fichada.descansos) {
                    const solape = Math.min(d.hasta, r.ms) - Math.max(d.desde, inicio);
                    if (solape > 0) minutosDescanso += solape / 60000;
                }
            }
            minutos = (r.ms - inicio) / 60000 - (descontar ? minutosDescanso : 0);
            // Para objetivos y rendimiento los descansos fichados siempre se descuentan
            // (así no depende del interruptor de cada PC).
            minutosObj = (r.ms - inicio) / 60000 - minutosDescanso;
            if (minutosObj < 1 || minutosObj > MAX_MINUTOS_TRABAJO) minutosObj = null;
            if (minutos < 1 || minutos > MAX_MINUTOS_TRABAJO) { minutos = null; fuente = fuente === 'medido' ? 'fuera' : ''; }
        }
        const jornada = fichada?.turno ? { turno: fichada.turno, fecha: fichada.fecha } : jornadaDeHora(r.fechaISO, r.hora);
        const kg = r.unidades_producidas * gramosPorUnidad(r.m) / 1000;
        r.calc = {
            minutos, fuente, minutosDescanso, descontado: descontar, sinFichada: !fichada,
            uh: minutos ? r.unidades_producidas / (minutos / 60) : null,
            minutosObj, uhObj: minutosObj ? r.unidades_producidas / (minutosObj / 60) : null,
            turno: jornada.turno, fechaJornada: jornada.fecha,
            kg, scrap: Number(r.scrap) || 0,
        };
        ultimoPorMaquina.set(r.maquina, r.ms);
    }
    trabajos = lista;
}

// ---------- Filtros ----------
function leerFiltros() {
    return {
        desde: $('prod-desde').value, hasta: $('prod-hasta').value,
        maquina: $('prod-maquina').value, turno: $('prod-turno').value, operario: $('prod-operario').value,
        buscar: textoBusqueda(),
    };
}
// El código o la medida se buscan con la lupa de arriba (el buscador general).
// Si se eligió un producto de la lista desplegable ("1045 · 30×40×60 · nombre"), vale solo el código.
function textoBusqueda() {
    const valor = state.currentActivePanel === 'produccion' ? state.elements.buscador?.value || '' : '';
    const elegido = valor.match(/^\s*(\d{4})\s*·/);
    if (elegido) return elegido[1];
    return normalizar(valor).replace(/\s+/g, '').replace(/[×*]/g, 'x').replace(/,/g, '.');
}
function coincideBusqueda(t, q) {
    if (!q) return true;
    if (/^\d+$/.test(q)) return String(t.codigo || '').startsWith(q);
    const medida = claveMedida(t.m);
    return medida.startsWith(q) || normalizar(t.medida).replace(/\s+/g, '').startsWith(q);
}
function filtrar() {
    const f = leerFiltros();
    return trabajos.filter(t =>
        (!f.desde || t.calc.fechaJornada >= f.desde) && (!f.hasta || t.calc.fechaJornada <= f.hasta)
        && (!f.maquina || t.maquina === f.maquina)
        && (!f.turno || t.calc.turno === f.turno)
        && (!f.operario || t.operario === f.operario)
        && coincideBusqueda(t, f.buscar));
}

// ---------- Cuentas ----------
function resumir(lista) {
    const unidades = lista.reduce((s, t) => s + t.unidades_producidas, 0);
    const medidos = lista.filter(t => t.calc.minutos);
    const horas = medidos.reduce((s, t) => s + t.calc.minutos, 0) / 60;
    const unidadesMedidas = medidos.reduce((s, t) => s + t.unidades_producidas, 0);
    const kg = lista.reduce((s, t) => s + t.calc.kg, 0);
    const scrap = lista.reduce((s, t) => s + t.calc.scrap, 0);
    const mejor = medidos.reduce((b, t) => !b || t.calc.uh > b.calc.uh ? t : b, null);
    const turnos = new Map();
    for (const t of lista) {
        const k = `${t.calc.fechaJornada}|${t.calc.turno}|${t.maquina}`;
        turnos.set(k, (turnos.get(k) || 0) + t.unidades_producidas);
    }
    const porTurno = [...turnos.values()];
    return {
        trabajos: lista.length, unidades, horas, medidos: medidos.length,
        uh: horas > 0 ? unidadesMedidas / horas : null,
        kg, scrap, scrapPct: kg > 0 ? scrap / kg * 100 : null,
        turnos: porTurno.length, uTurno: porTurno.length ? unidades / porTurno.length : null,
        maxTurno: porTurno.length ? Math.max(...porTurno) : null,
        mejor,
    };
}

// ---------- Dibujo ----------
function pintarKpis(r) {
    const tiles = [
        ['Trabajos', num(r.trabajos), `${num(r.medidos)} con horas medidas`],
        ['Unidades', num(r.unidades), ''],
        ['Horas medidas', num(r.horas, 1), ''],
        ['Unidades por hora', num(r.uh, 0), 'promedio real'],
        ['Unidades por turno', num(r.uTurno, 0), `${num(r.turnos)} turnos-máquina`],
        ['Producción', `${num(r.kg, 0)} kg`, ''],
        ['Scrap', `${num(r.scrap, 1)} kg`, ''],
        ['Scrap %', r.scrapPct === null ? '—' : `${num(r.scrapPct, 1)} %`, 'scrap / producción'],
    ];
    $('prod-kpis').innerHTML = tiles.map(([titulo, valor, nota]) => `
        <div class="prod-kpi"><div class="prod-kpi-titulo">${titulo}</div><div class="prod-kpi-valor">${valor}</div>${nota ? `<div class="prod-kpi-nota">${nota}</div>` : ''}</div>`).join('');
}

function pintarMaquinas(lista) {
    const maquinas = maquinasPresentes().filter(m => lista.some(t => t.maquina === m));
    $('prod-maquinas').innerHTML = maquinas.length ? maquinas.map(maq => {
        const r = resumir(lista.filter(t => t.maquina === maq));
        const mejor = r.mejor;
        return `<div class="prod-maquina" style="--color:${colorMaquina(maq)}">
            <div class="prod-maquina-nombre">${esc(maq)}</div>
            <div class="prod-maquina-grande">${num(r.uh)} <small>u/h</small></div>
            <dl>
                <dt>Unidades por turno</dt><dd>${num(r.uTurno)}</dd>
                <dt>Mejor turno</dt><dd>${num(r.maxTurno)} u</dd>
                <dt>Máximo u/h</dt><dd>${mejor ? `${num(mejor.calc.uh)} <small>(cód ${esc(mejor.codigo)})</small>` : '—'}</dd>
                <dt>Unidades</dt><dd>${num(r.unidades)}</dd>
                <dt>Horas</dt><dd>${num(r.horas, 1)}</dd>
                <dt>Scrap</dt><dd>${r.scrapPct === null ? '—' : `${num(r.scrapPct, 1)} %`}</dd>
            </dl>
        </div>`;
    }).join('') : '<div class="text-muted">Sin trabajos en este filtro.</div>';
}

function colorTexto() { return getComputedStyle(document.body).color || '#ccc'; }
function opcionesBase(extra = {}) {
    const c = colorTexto();
    return {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { labels: { color: c, boxWidth: 12 } } },
        scales: {
            x: { ticks: { color: c }, grid: { color: 'rgba(128,128,128,.15)' }, ...(extra.x || {}) },
            y: { ticks: { color: c }, grid: { color: 'rgba(128,128,128,.15)' }, beginAtZero: true, ...(extra.y || {}) },
        },
    };
}
function dibujar(id, config) {
    if (typeof Chart === 'undefined') return;
    graficos[id]?.destroy();
    graficos[id] = new Chart($(id), config);
}

function pintarGraficos(lista) {
    const maquinas = maquinasPresentes().filter(m => lista.some(t => t.maquina === m));
    const fechas = lista.map(t => t.calc.fechaJornada).sort();
    const dias = fechas.length ? (new Date(fechas.at(-1)) - new Date(fechas[0])) / 86400000 : 0;
    const porMes = dias > 62;
    const claveTiempo = t => porMes ? t.calc.fechaJornada.slice(0, 7) : t.calc.fechaJornada;
    const etiquetas = [...new Set(lista.map(claveTiempo))].sort();
    const formatoEtiqueta = k => porMes ? k.split('-').reverse().join('/') : k.slice(8, 10) + '/' + k.slice(5, 7);
    $('prod-titulo-evolucion').textContent = porMes ? 'Unidades por mes' : 'Unidades por día';
    $('prod-titulo-uh').textContent = porMes ? 'Unidades por hora, por mes' : 'Unidades por hora, por día';

    dibujar('prod-graf-unidades', {
        type: 'bar',
        data: {
            labels: etiquetas.map(formatoEtiqueta),
            datasets: maquinas.map(maq => ({
                label: maq, backgroundColor: colorMaquina(maq),
                data: etiquetas.map(k => lista.filter(t => t.maquina === maq && claveTiempo(t) === k).reduce((s, t) => s + t.unidades_producidas, 0)),
            })),
        },
        options: opcionesBase({ x: { stacked: true }, y: { stacked: true } }),
    });

    dibujar('prod-graf-uh', {
        type: 'line',
        data: {
            labels: etiquetas.map(formatoEtiqueta),
            datasets: maquinas.map(maq => ({
                label: maq, borderColor: colorMaquina(maq), backgroundColor: colorMaquina(maq), spanGaps: true, tension: .25,
                data: etiquetas.map(k => resumir(lista.filter(t => t.maquina === maq && claveTiempo(t) === k)).uh ?? null),
            })),
        },
        options: opcionesBase(),
    });

    const turnos = nombreTurnos().filter(n => lista.some(t => t.calc.turno === n));
    dibujar('prod-graf-turnos', {
        type: 'bar',
        data: {
            labels: turnos,
            datasets: maquinas.map(maq => ({
                label: maq, backgroundColor: colorMaquina(maq),
                data: turnos.map(n => resumir(lista.filter(t => t.maquina === maq && t.calc.turno === n)).uh ?? 0),
            })),
        },
        options: opcionesBase(),
    });

    const horas = Array.from({ length: 24 }, (_, h) => h);
    dibujar('prod-graf-horas', {
        type: 'bar',
        data: {
            labels: horas.map(h => `${dos(h)}h`),
            datasets: maquinas.map(maq => ({
                label: maq, backgroundColor: colorMaquina(maq),
                data: horas.map(h => lista.filter(t => t.maquina === maq && new Date(t.ms).getHours() === h).reduce((s, t) => s + t.unidades_producidas, 0)),
            })),
        },
        options: opcionesBase({ x: { stacked: true }, y: { stacked: true } }),
    });
}

function filaResumen(nombre, r, extra = '') {
    return `<tr>${nombre}<td class="text-end">${num(r.trabajos)}</td><td class="text-end">${num(r.unidades)}</td><td class="text-end">${num(r.horas, 1)}</td>
        <td class="text-end"><b>${num(r.uh)}</b></td><td class="text-end">${num(r.uTurno)}</td><td class="text-end">${num(r.maxTurno)}</td>
        <td class="text-end">${r.scrapPct === null ? '—' : num(r.scrapPct, 1) + ' %'}</td>${extra}</tr>`;
}
const cabeceraResumen = primera => `<thead><tr><th>${primera}</th><th class="text-end">Trabajos</th><th class="text-end">Unidades</th><th class="text-end">Horas</th>
    <th class="text-end">u/h</th><th class="text-end">u/turno</th><th class="text-end">Mejor turno</th><th class="text-end">Scrap</th></tr></thead>`;

function pintarTablasChicas(lista) {
    const turnos = nombreTurnos().filter(n => lista.some(t => t.calc.turno === n));
    $('prod-tabla-turnos').innerHTML = cabeceraResumen('Turno') + '<tbody>' + (turnos.map(n => filaResumen(`<td>${esc(n)}</td>`, resumir(lista.filter(t => t.calc.turno === n)))).join('')
        || '<tr><td colspan="8" class="text-muted">Sin datos</td></tr>') + '</tbody>';
    const operarios = [...new Set(lista.map(t => t.operario))].sort((a, b) => a.localeCompare(b));
    $('prod-tabla-operarios').innerHTML = cabeceraResumen('Operario') + '<tbody>' + (operarios.map(n => filaResumen(`<td>${esc(n)}</td>`, resumir(lista.filter(t => t.operario === n)))).join('')
        || '<tr><td colspan="8" class="text-muted">Sin datos</td></tr>') + '</tbody>';
}

// ---------- Tabla por código o medida ----------
function grupos(lista) {
    const porCodigo = $('prod-agrupar').value === 'codigo';
    const mapa = new Map();
    for (const t of lista) {
        const clave = porCodigo ? t.codigo : claveMedida(t.m) || t.medida;
        if (!mapa.has(clave)) mapa.set(clave, []);
        mapa.get(clave).push(t);
    }
    const maquinas = maquinasPresentes();
    let filas = [...mapa.entries()].map(([clave, ts]) => {
        const r = resumir(ts);
        const medidos = ts.filter(t => t.calc.uh);
        const peor = medidos.reduce((b, t) => !b || t.calc.uh < b.calc.uh ? t : b, null);
        const porMaquina = Object.fromEntries(maquinas.map(m => [m, resumir(ts.filter(t => t.maquina === m))]));
        const codigos = [...new Set(ts.map(t => t.codigo))];
        return {
            clave, trabajos: ts, r, porMaquina,
            titulo: porCodigo ? clave : textoMedida(ts[0].m) || clave,
            detalle: porCodigo ? textoMedida(ts.at(-1).m) : codigos.slice(0, 4).join(', ') + (codigos.length > 4 ? '…' : ''),
            enMaquinas: maquinas.filter(m => porMaquina[m].trabajos > 0).length,
            uh: r.uh ?? -1, max: r.mejor?.calc.uh ?? -1, min: peor?.calc.uh ?? -1, mejor: r.mejor, peor,
            unidades: r.unidades, cant: ts.length, scrap: r.scrapPct ?? -1, ultimo: Math.max(...ts.map(t => t.ms)),
        };
    });
    if ($('prod-varias-maquinas').checked) filas = filas.filter(f => f.enMaquinas > 1);
    const { campo, asc } = orden;
    filas.sort((a, b) => {
        const va = campo.startsWith('maq:') ? (a.porMaquina[campo.slice(4)]?.uh ?? -1) : a[campo];
        const vb = campo.startsWith('maq:') ? (b.porMaquina[campo.slice(4)]?.uh ?? -1) : b[campo];
        const c = typeof va === 'string' ? va.localeCompare(vb, 'es', { numeric: true }) : va - vb;
        return asc ? c : -c;
    });
    return { filas, porCodigo, maquinas: maquinas.filter(m => lista.some(t => t.maquina === m)) };
}

function pintarGrupos(lista) {
    const { filas, porCodigo, maquinas } = grupos(lista);
    const th = (campo, texto, clase = 'text-end') => `<th class="${clase} prod-ordenable${orden.campo === campo ? ' activo' : ''}" data-orden="${esc(campo)}">${texto}${orden.campo === campo ? (orden.asc ? ' ▲' : ' ▼') : ''}</th>`;
    const columnas = 10 + maquinas.length;
    const cabecera = `<thead><tr>${th('titulo', porCodigo ? 'Código' : 'Medida', '')}<th>${porCodigo ? 'Medida' : 'Códigos'}</th>
        ${th('cant', 'Trabajos')}${th('unidades', 'Unidades')}${th('uh', 'u/h prom.')}${th('max', 'u/h máx.')}${th('min', 'u/h mín.')}
        ${maquinas.map(m => th('maq:' + m, `u/h ${esc(m)}`)).join('')}${th('scrap', 'Scrap')}${th('ultimo', 'Último')}</tr></thead>`;
    const cuerpo = filas.map(f => {
        const abierto = grupoAbierto === f.clave;
        const valoresMaq = maquinas.map(m => f.porMaquina[m].uh);
        const mejorMaq = Math.max(...valoresMaq.filter(Number.isFinite));
        return `<tr class="prod-fila-grupo${abierto ? ' abierta' : ''}" data-grupo="${esc(f.clave)}">
            <td><b>${esc(f.titulo)}</b></td><td class="text-muted">${esc(f.detalle)}</td>
            <td class="text-end">${num(f.cant)}</td><td class="text-end">${num(f.unidades)}</td>
            <td class="text-end"><b>${num(f.r.uh)}</b></td>
            <td class="text-end">${f.mejor ? `${num(f.mejor.calc.uh)} <small class="text-muted">${esc(f.mejor.maquina)}</small>` : '—'}</td>
            <td class="text-end">${f.peor ? `${num(f.peor.calc.uh)} <small class="text-muted">${esc(f.peor.maquina)}</small>` : '—'}</td>
            ${valoresMaq.map(v => `<td class="text-end${f.enMaquinas > 1 && v === mejorMaq ? ' prod-mejor' : ''}">${num(v)}</td>`).join('')}
            <td class="text-end">${f.r.scrapPct === null ? '—' : num(f.r.scrapPct, 1) + ' %'}</td>
            <td class="text-end text-muted">${new Date(f.ultimo).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' })}</td>
        </tr>${abierto ? `<tr class="prod-detalle"><td colspan="${columnas}">${detalleGrupo(f.trabajos)}</td></tr>` : ''}`;
    }).join('');
    $('prod-tabla-grupos').innerHTML = cabecera + '<tbody>' + (cuerpo || `<tr><td colspan="${columnas}" class="text-muted">Sin trabajos en este filtro.</td></tr>`) + '</tbody>';
}

const textoFuente = t => ({
    medido: 'del inicio al cierre del trabajo en la carga',
    entrada: 'registro viejo: desde la entrada fichada',
    anterior: 'registro viejo: desde el trabajo anterior',
    fuera: 'tiempo fuera de rango (menos de 1 min o más de 14 h)',
}[t.calc.fuente] || (t.calc.sinFichada ? 'registro viejo sin fichada ni trabajo anterior en el turno' : 'tiempo fuera de rango'));
const horaCorta = ms => new Date(ms).toTimeString().slice(0, 5);
function detalleGrupo(ts) {
    const admin = esAdmin();
    const filas = [...ts].sort((a, b) => b.ms - a.ms).slice(0, 200).map(t => {
        const descanso = t.calc.minutosDescanso >= 1
            ? ` · descanso en el medio: ${num(t.calc.minutosDescanso)} min (${t.calc.descontado ? 'descontado' : 'contado como trabajo'})` : '';
        return `<tr>
        <td>${t.fechaISO.split('-').reverse().join('/')}</td>
        <td>${t.iniMs !== null ? `${horaCorta(t.iniMs)}–${horaCorta(t.ms)}` : `fin ${esc(String(t.hora).slice(0, 5))}`}</td><td>${esc(t.calc.turno)}</td>
        <td>${esc(t.maquina)}</td><td>${esc(t.operario)}</td><td>${esc(t.codigo)}</td><td>${textoMedida(t.m)}</td>
        <td class="text-end">${num(t.unidades_producidas)}</td>
        <td class="text-end" title="${esc(textoFuente(t) + descanso)}">${t.calc.minutos ? `${num(t.calc.minutos)} min${t.calc.fuente === 'entrada' ? ' ⏱' : ''}${descanso ? ' ☕' : ''}` : '—'}</td>
        <td class="text-end"><b>${num(t.calc.uh)}</b></td><td class="text-end">${num(t.calc.scrap, 2)}</td>
        <td class="text-muted">${t.editadoEn ? 'corregido' : ''}</td>
        ${admin ? `<td class="text-end"><button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" data-borrar="${esc(t.id)}" title="Borrar este registro"><i class="bi bi-trash"></i></button></td>` : ''}</tr>`;
    }).join('');
    return `<table class="table table-sm mb-0 prod-tabla-detalle"><thead><tr><th>Fecha</th><th>Horario</th><th>Turno</th><th>Máquina</th><th>Operario</th><th>Cód.</th><th>Medida</th>
        <th class="text-end">Unidades</th><th class="text-end">Tiempo</th><th class="text-end">u/h</th><th class="text-end">Scrap kg</th><th></th>${admin ? '<th></th>' : ''}</tr></thead><tbody>${filas}</tbody></table>
        <small class="text-muted">☕ = hubo un descanso fichado en el medio (pasá el mouse por el tiempo para ver cuánto). ⏱ = registro viejo, medido desde la entrada fichada. ${ts.length > 200 ? 'Se muestran los últimos 200.' : ''}</small>`;
}

// ---------- Borrar (solo administrador) ----------
function borrarRegistro(id) {
    const t = trabajos.find(x => x.id === id);
    if (!t || !esAdmin()) return;
    showConfirm(`¿Borrar el trabajo de <b>${esc(t.operario)}</b> en <b>${esc(t.maquina)}</b>, código <b>${esc(t.codigo)}</b> (${textoMedida(t.m)}), del ${t.fechaISO.split('-').reverse().join('/')}: <b>${num(t.unidades_producidas)} unidades</b>?<br><br>No se puede deshacer.`, async ok => {
        if (!ok) return;
        try {
            await deleteDoc(doc(getUserCollection('produccion'), id));
            showNotification('Registro borrado.', 'success');
        } catch (e) {
            console.error('No se pudo borrar el registro:', e);
            showAlert('No se pudo borrar. Revisá la conexión.', 'danger');
        }
    });
}
function borrarEnCurso(id) {
    const t = enCurso.find(x => x.id === id);
    if (!t || !esAdmin()) return;
    showConfirm(`¿Borrar el trabajo ${t.estado === 'detenido' ? 'detenido' : 'abierto'} de <b>${esc(t.operario)}</b> en <b>${esc(t.maquina)}</b>, código <b>${esc(t.codigo)}</b>?<br><br>Desaparece de la web de carga y no se registra.`, async ok => {
        if (!ok) return;
        try {
            await deleteDoc(doc(getUserCollection('produccionEnCurso'), id));
            showNotification('Trabajo borrado.', 'success');
        } catch (e) {
            console.error('No se pudo borrar el trabajo abierto:', e);
            showAlert('No se pudo borrar. Revisá la conexión.', 'danger');
        }
    });
}

// ---------- Trabajos abiertos ahora ----------
const duracionTexto = ms => { const min = Math.max(0, Math.floor(ms / 60000)); return `${Math.floor(min / 60)}:${dos(min % 60)} h`; };
function pintarEnCurso() {
    const cont = $('prod-en-curso');
    if (!cont) return;
    if (!enCurso.length) { cont.innerHTML = ''; cont.hidden = true; return; }
    cont.hidden = false;
    const admin = esAdmin();
    const ahora = Date.now();
    const lista = [...enCurso].sort((a, b) => a.maquina.localeCompare(b.maquina) || a.inicioMs - b.inicioMs);
    cont.innerHTML = `<h6 class="prod-titulo-seccion">Trabajos abiertos ahora</h6><div class="prod-en-curso-lista">${lista.map(t => {
        const detenido = t.estado === 'detenido';
        const fin = detenido && t.detenidoMs ? t.detenidoMs : ahora;
        return `<div class="prod-en-curso-item${detenido ? ' detenido' : ''}" style="--color:${colorMaquina(t.maquina)}">
            <div><b>${esc(t.maquina)}</b> · ${esc(t.operario)}</div>
            <div class="text-muted small">Cód ${esc(t.codigo)} · ${textoMedida(medidaDe(t))} · desde ${horaCorta(t.inicioMs)}</div>
            <div class="prod-en-curso-reloj">${duracionTexto(fin - t.inicioMs)} ${detenido ? '<span class="badge bg-warning text-dark">detenido, falta cerrarlo</span>' : '<span class="badge bg-success">en marcha</span>'}</div>
            ${admin ? `<button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" data-borrar-en-curso="${esc(t.id)}" title="Borrar este trabajo abierto"><i class="bi bi-trash"></i></button>` : ''}
        </div>`;
    }).join('')}</div>`;
}

// =====================================================================================
// Objetivos y rendimiento
//  · Objetivo por hora de cada producto (código) = el máximo de unidades por hora que se cortó (A, automático).
//    El administrador lo puede fijar a mano (M); si después un trabajo lo supera, el récord pasa a ser el objetivo.
//  · Objetivo del turno = objetivo por hora × 8 h.
//  · Cada trabajo se compara con el objetivo que había cuando se hizo: más del 100 % es récord (dorado),
//    desde "verde" % es verde, desde "amarillo" % es amarillo y debajo es rojo.
// =====================================================================================
function nivelDe(pct) {
    if (pct > 100) return 'record';
    if (pct >= configCarga.umbrales.verde) return 'verde';
    if (pct >= configCarga.umbrales.amarillo) return 'amarillo';
    return 'rojo';
}
const NIVELES = {
    record: '🏆 Récord', verde: 'Verde', amarillo: 'Amarillo', rojo: 'Rojo',
    primero: '1er corte', sinTiempo: 'Sin tiempo', abierto: 'En marcha', detenido: 'Detenido',
};
const chipNivel = (nivel, pct) => `<span class="prod-nivel prod-nivel-${nivel}" title="${esc(NIVELES[nivel] || '')}">${pct !== null && pct !== undefined ? `${nivel === 'record' ? '🏆 ' : ''}${num(pct)} %` : esc(NIVELES[nivel] || '—')}</span>`;
const chipModo = modo => modo ? `<span class="prod-modo prod-modo-${modo}" title="${modo === 'M' ? 'Puesto a mano por el administrador' : 'Automático: el máximo que se cortó'}">${modo}</span>` : '';
const fechaCorta = ms => Number.isFinite(ms) ? new Date(ms).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—';
const nombreProducto = codigo => String(productosDocs.get(codigo)?.nombre || '');
function medidaProducto(codigo) {
    const m = medidaDe(productosDocs.get(codigo) || {});
    if (m) return m;
    const ultimo = trabajos.findLast?.(t => t.codigo === codigo && t.m) || [...trabajos].reverse().find(t => t.codigo === codigo && t.m);
    return ultimo?.m || null;
}

function calcularObjetivos() {
    objetivosCalc = new Map();
    const porCodigo = new Map();
    for (const t of trabajos) {   // trabajos ya está en orden de fecha
        if (!porCodigo.has(t.codigo)) porCodigo.set(t.codigo, []);
        porCodigo.get(t.codigo).push(t);
    }
    for (const codigo of new Set([...porCodigo.keys(), ...productosDocs.keys()])) {
        const p = productosDocs.get(codigo) || {};
        const manual = Number(p.objetivoManual) > 0 ? Number(p.objetivoManual) : null;
        const manualEn = manual !== null ? (Number(p.objetivoManualEn) || 0) : Infinity;
        let mejor = null, mejorDesdeManual = null;
        const vigente = ms => {
            if (manual !== null && ms >= manualEn) {
                return mejorDesdeManual && mejorDesdeManual.calc.uhObj > manual
                    ? { uh: mejorDesdeManual.calc.uhObj, modo: 'A', ref: mejorDesdeManual }
                    : { uh: manual, modo: 'M', ref: null, desde: manualEn };
            }
            return mejor ? { uh: mejor.calc.uhObj, modo: 'A', ref: mejor } : null;
        };
        for (const t of porCodigo.get(codigo) || []) {
            const uh = t.calc.uhObj;
            if (!uh) { t.rend = { nivel: 'sinTiempo', obj: vigente(t.ms), pct: null }; continue; }
            const obj = vigente(t.ms);
            const pct = obj ? uh / obj.uh * 100 : null;
            t.rend = { obj, pct, nivel: obj ? nivelDe(pct) : 'primero' };
            if (!mejor || uh > mejor.calc.uhObj) mejor = t;
            if (t.ms >= manualEn && (!mejorDesdeManual || uh > mejorDesdeManual.calc.uhObj)) mejorDesdeManual = t;
        }
        objetivosCalc.set(codigo, vigente(Infinity));
    }
}

// El objetivo vigente se guarda en el producto para que lo vea la web de carga (lo hace la PC del administrador).
const objetivoGuardado = new Map();   // código -> lo último que se mandó a guardar
const productosBorrados = new Set();  // borrados en esta sesión: no se vuelven a crear mientras llegan los cambios
function sincronizarObjetivos() {
    if (!esAdmin() || !cargado || !productosLeidos || !state.asistenciaCargada) return;
    for (const [codigo, obj] of objetivosCalc) {
        if (!/^\d{4}$/.test(codigo) || productosBorrados.has(codigo)) continue;
        const deseado = obj ? {
            uh: Math.round(obj.uh), modo: obj.modo,
            ...(obj.ref ? { ms: obj.ref.ms, operario: obj.ref.operario, maquina: obj.ref.maquina, registroId: obj.ref.id } : {}),
        } : null;
        const p = productosDocs.get(codigo);
        const actual = p?.objetivo || null;
        if ((actual?.uh ?? null) === (deseado?.uh ?? null) && (actual?.modo ?? null) === (deseado?.modo ?? null)) continue;
        const firma = JSON.stringify(deseado);
        if (objetivoGuardado.get(codigo) === firma) continue;
        objetivoGuardado.set(codigo, firma);
        const datos = { objetivo: deseado };
        if (!p) {   // código viejo sin producto: se crea con la medida del último trabajo
            const m = medidaProducto(codigo);
            if (!m) continue;
            Object.assign(datos, { medida: `${m.ancho}x${m.largo}x${m.espesor}`, ...m, actualizadoEn: new Date(), actualizadoPor: state.usuario?.uid || '' });
        }
        setDoc(doc(getUserCollection('produccionMedidas'), codigo), datos, { merge: true })
            .catch(e => { objetivoGuardado.delete(codigo); console.error('No se pudo guardar el objetivo de', codigo, e); });
    }
}

// Estadísticas de unidades por hora de una lista de trabajos (con los descansos descontados).
function estadisticasUh(lista) {
    const medidos = lista.filter(t => t.calc.uhObj);
    const horas = medidos.reduce((s, t) => s + t.calc.minutosObj, 0) / 60;
    const unidades = medidos.reduce((s, t) => s + t.unidades_producidas, 0);
    const max = medidos.reduce((b, t) => !b || t.calc.uhObj > b.calc.uhObj ? t : b, null);
    const min = medidos.reduce((b, t) => !b || t.calc.uhObj < b.calc.uhObj ? t : b, null);
    const conPct = lista.filter(t => Number.isFinite(t.rend?.pct));
    return {
        cortes: lista.length, unidades: lista.reduce((s, t) => s + t.unidades_producidas, 0),
        prom: horas > 0 ? unidades / horas : null, max, min,
        rendProm: conPct.length ? conPct.reduce((s, t) => s + t.rend.pct, 0) / conPct.length : null,
        ultimo: lista.length ? Math.max(...lista.map(t => t.ms)) : null,
        primero: lista.length ? Math.min(...lista.map(t => t.iniMs ?? t.ms)) : null,
        kg: lista.reduce((s, t) => s + t.calc.kg, 0), scrap: lista.reduce((s, t) => s + t.calc.scrap, 0),
    };
}

function ordenarFilas(filas, { campo, asc }) {
    return filas.sort((a, b) => {
        const va = a[campo], vb = b[campo];
        const vaVacio = va === null || va === undefined || va === '' || (typeof va === 'number' && !Number.isFinite(va));
        const vbVacio = vb === null || vb === undefined || vb === '' || (typeof vb === 'number' && !Number.isFinite(vb));
        if (vaVacio || vbVacio) return vaVacio === vbVacio ? 0 : (vaVacio ? 1 : -1);   // los vacíos siempre al final
        const c = typeof va === 'string' ? va.localeCompare(vb, 'es', { numeric: true }) : va - vb;
        return asc ? c : -c;
    });
}
function thOrden(tabla, campo, texto, clase = 'text-end') {
    const o = ordenes[tabla];
    return `<th class="${clase} prod-ordenable${o.campo === campo ? ' activo' : ''}" data-tabla="${tabla}" data-ordenar="${esc(campo)}">${texto}${o.campo === campo ? (o.asc ? ' ▲' : ' ▼') : ''}</th>`;
}
const CAMPOS_TEXTO = ['codigo', 'nombre', 'medida', 'operario', 'maquina', 'nombreGrupo'];

// ---------- Vista Productos ----------
// Todos los productos: los cargados en el catálogo y los que aparecen en algún trabajo.
const todosLosCodigos = () => [...new Set([...trabajos.map(t => t.codigo), ...productosDocs.keys()])].filter(c => c && !productosBorrados.has(c));
const textoProducto = codigo => [codigo, textoMedida(medidaProducto(codigo)), nombreProducto(codigo)].filter(x => x && x !== '—').join(' · ');
function filasProductos(lista) {
    const porCodigo = new Map();
    for (const t of lista) { if (!porCodigo.has(t.codigo)) porCodigo.set(t.codigo, []); porCodigo.get(t.codigo).push(t); }
    const q = leerFiltros().buscar;
    const codigos = todosLosCodigos().filter(c => coincideBusqueda({ codigo: c, m: medidaProducto(c), medida: '' }, q));
    return codigos.map(codigo => {
        const ts = porCodigo.get(codigo) || [];
        const e = estadisticasUh(ts);
        const obj = objetivosCalc.get(codigo) || null;
        const m = medidaProducto(codigo);
        const operarios = [...new Set(ts.map(t => t.operario))];
        return {
            codigo, nombre: nombreProducto(codigo), m, medida: claveMedida(m),
            cortes: e.cortes, unidades: e.unidades, prom: e.prom, max: e.max?.calc.uhObj ?? null, min: e.min?.calc.uhObj ?? null,
            maxT: e.max, minT: e.min, obj: obj?.uh ?? null, modo: obj?.modo || null, obj8: obj ? obj.uh * HORAS_TURNO : null,
            rend: e.rendProm, operarios, nOperarios: operarios.length, ultimo: e.ultimo,
        };
    });
}
let ordenProductosVisible = [];   // para pasar de producto con las flechas de la ficha
function pintarProductos(lista) {
    $('prod-btn-nuevo-producto').hidden = !esAdmin();
    const filas = ordenarFilas(filasProductos(lista), ordenes.productos);
    ordenProductosVisible = filas.map(f => f.codigo);
    $('prod-productos-cuenta').textContent = num(filas.length);
    const th = (c, t, cl) => thOrden('productos', c, t, cl);
    $('prod-tabla-productos').innerHTML = `<thead><tr>${th('codigo', 'Código', '')}${th('medida', 'Medida', '')}${th('nombre', 'Nombre', '')}
        ${th('cortes', 'Cortes')}${th('unidades', 'Unidades')}${th('prom', 'u/h prom.')}${th('max', 'u/h máx.')}${th('min', 'u/h mín.')}
        ${th('obj', 'Objetivo u/h')}${th('obj8', `Objetivo ${HORAS_TURNO} h`)}${th('rend', 'Rend. prom.')}${th('nOperarios', 'Operarios')}${th('ultimo', 'Último corte')}</tr></thead>
        <tbody>${filas.map(f => `<tr class="prod-fila-producto${f.codigo === perfilAbierto ? ' prod-fila-elegida' : ''}" data-producto="${esc(f.codigo)}">
            <td><b>${esc(f.codigo)}</b></td><td>${textoMedida(f.m)}</td><td class="text-muted">${esc(f.nombre)}</td>
            <td class="text-end">${num(f.cortes)}</td><td class="text-end">${num(f.unidades)}</td>
            <td class="text-end"><b>${num(f.prom)}</b></td>
            <td class="text-end">${f.maxT ? `${num(f.max)} <small class="text-muted">${esc(f.maxT.operario)}</small>` : '—'}</td>
            <td class="text-end">${f.minT ? `${num(f.min)} <small class="text-muted">${esc(f.minT.operario)}</small>` : '—'}</td>
            <td class="text-end"><b>${num(f.obj)}</b>${chipModo(f.modo)}</td><td class="text-end">${num(f.obj8)}</td>
            <td class="text-end">${f.rend !== null ? chipNivel(nivelDe(f.rend), f.rend) : '—'}</td>
            <td class="text-end" title="${esc(f.operarios.join(', '))}">${num(f.nOperarios)}</td>
            <td class="text-end text-muted">${fechaCorta(f.ultimo)}</td></tr>`).join('')
            || '<tr><td colspan="13" class="text-muted">No hay productos que coincidan con la búsqueda.</td></tr>'}</tbody>`;
}

// ---------- Balanza: ¿la producción está abajo, en el óptimo o arriba del objetivo? ----------
// Compara lo hecho con lo que se tendría que haber hecho: objetivo por hora de cada producto × horas trabajadas.
const BALANZA_MIN = 40, BALANZA_MAX = 130;   // la escala va de 40 a 130 % del objetivo (lo de afuera queda en el tope)
function pintarBalanza(cont, lista, titulo) {
    if (!cont) return;
    const u = configCarga.umbrales;
    const medidos = lista.filter(t => t.calc.uhObj && t.rend?.obj?.uh);
    const esperado = medidos.reduce((s, t) => s + t.rend.obj.uh * t.calc.minutosObj / 60, 0);
    const hecho = medidos.reduce((s, t) => s + t.unidades_producidas, 0);
    const pct = esperado > 0 ? hecho / esperado * 100 : null;
    const cx = 120, cy = 118, r = 92;
    const fraccion = p => (Math.min(BALANZA_MAX, Math.max(BALANZA_MIN, p)) - BALANZA_MIN) / (BALANZA_MAX - BALANZA_MIN);
    const punto = p => { const a = Math.PI - fraccion(p) * Math.PI; return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
    const arco = (p1, p2, clase) => { const [x1, y1] = punto(p1), [x2, y2] = punto(p2); return `<path class="${clase}" d="M${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}"/>`; };
    const marca = (p, texto) => { const [x, y] = punto(p); const [xt, yt] = [cx + (x - cx) * 1.17, cy + (y - cy) * 1.17]; return `<text class="prod-balanza-marca" x="${xt.toFixed(1)}" y="${yt.toFixed(1)}">${texto}</text>`; };
    const firmaEscala = `${u.verde}|${u.amarillo}`;
    if (cont.dataset.escala !== firmaEscala) {
        cont.dataset.escala = firmaEscala;
        cont.innerHTML = `<div class="card-body">
            <div class="prod-balanza-titulo"><i class="bi bi-speedometer me-1"></i><span></span></div>
            <svg viewBox="0 0 240 140" class="prod-balanza-svg" role="img">
                <path class="prod-balanza-fondo" d="M${punto(BALANZA_MIN).join(' ')} A${r} ${r} 0 0 1 ${punto(BALANZA_MAX).join(' ')}"/>
                ${arco(BALANZA_MIN, u.amarillo, 'zona-rojo')}${arco(u.amarillo, u.verde, 'zona-amarillo')}${arco(u.verde, 100, 'zona-verde')}${arco(100, BALANZA_MAX, 'zona-record')}
                ${marca(u.amarillo, u.amarillo)}${marca(u.verde, u.verde)}${marca(100, '100')}
                <text class="prod-balanza-lado" x="22" y="136">Abajo</text><text class="prod-balanza-lado" x="218" y="136" text-anchor="end">Arriba</text>
                <g class="prod-balanza-aguja" style="transform: rotate(-90deg)"><path d="M${cx - 4} ${cy} L${cx} ${cy - r + 10} L${cx + 4} ${cy} Z"/><circle cx="${cx}" cy="${cy}" r="8"/></g>
            </svg>
            <div class="prod-balanza-valor"><b></b><span></span></div>
            <small class="prod-balanza-pie"></small>
        </div>`;
    }
    const nivel = pct === null ? '' : pct > 100 ? 'record' : pct >= u.verde ? 'verde' : pct >= u.amarillo ? 'amarillo' : 'rojo';
    const estado = pct === null ? 'Sin trabajos medidos con objetivo' : pct > 100 ? 'Arriba del objetivo' : pct >= u.verde ? 'Óptimo' : 'Abajo del objetivo';
    cont.className = `card prod-balanza ${nivel}`;
    cont.querySelector('.prod-balanza-titulo span').textContent = titulo;
    // Se espera un cuadro para que la aguja se mueva con la transición (también la primera vez).
    const aguja = cont.querySelector('.prod-balanza-aguja');
    const grados = pct === null ? -90 : fraccion(pct) * 180 - 90;
    requestAnimationFrame(() => { aguja.style.transform = `rotate(${grados.toFixed(1)}deg)`; });
    cont.querySelector('.prod-balanza-valor b').textContent = pct === null ? '—' : `${num(pct)} %`;
    cont.querySelector('.prod-balanza-valor span').textContent = estado;
    cont.querySelector('.prod-balanza-pie').textContent = pct === null
        ? 'Hace falta que los productos tengan objetivo y los trabajos tiempo medido.'
        : `Hecho ${num(hecho)} u · debía ${num(esperado)} u (objetivo × horas) · ${num(medidos.length)} trabajo${medidos.length === 1 ? '' : 's'}`;
    cont.querySelector('svg').setAttribute('aria-label', `${titulo}: ${pct === null ? 'sin datos' : `${num(pct)} % del objetivo, ${estado}`}`);
}

// ---------- Ficha de un producto ----------
// Mismo diseño que la ficha del personal. Sin producto elegido se ve el selector y abajo el general.
let fichaPintada = null;          // el producto que muestra la ficha ahora
let direccionFicha = 1;
let cambioFichaEnCurso = 0;
function deslizar(elementos, aplicar, direccion) {
    // La misma animación que al pasar de operario en Personal
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !elementos.every(el => el?.animate)) return aplicar();
    const turno = ++cambioFichaEnCurso;
    const salida = elementos.map(el => el.animate(
        [{ opacity: 1, transform: 'translateX(0)' }, { opacity: 0, transform: `translateX(${-direccion * 22}px)` }],
        { duration: 150, easing: 'ease-in', fill: 'forwards' }));
    Promise.race([Promise.all(salida.map(a => a.finished)).catch(() => {}), new Promise(r => setTimeout(r, 300))]).then(() => {
        if (turno !== cambioFichaEnCurso) return;
        aplicar();
        elementos.forEach(el => {
            el.getAnimations().forEach(a => a.cancel());
            el.animate([{ opacity: 0, transform: `translateX(${direccion * 22}px)` }, { opacity: 1, transform: 'translateX(0)' }],
                { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
        });
    });
}
// Al pasar del general a un producto (o al revés) los bloques entran de a uno, subiendo y apareciendo.
let modoPintado = null;
function aparecer(elementos) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    elementos.filter(el => el?.animate && !el.hidden).forEach((el, i) => {
        el.animate([{ opacity: 0, transform: 'translateY(16px) scale(0.985)' }, { opacity: 1, transform: 'none' }],
            { duration: 420, delay: Math.min(i, 10) * 55, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' });
    });
}
function elegirProducto(codigo, direccion = 1) {
    direccionFicha = direccion;
    perfilAbierto = codigo;
}

function pintarPerfil(lista = []) {
    const codigo = perfilAbierto;
    const cambio = codigo && fichaPintada && fichaPintada !== codigo;
    const aplicar = () => pintarFichaAhora(lista);
    if (cambio) {
        fichaPintada = codigo;
        deslizar([$('prod-ficha-datos'), $('prod-ficha-kpis'), $('prod-ficha-balanza'), $('prod-ficha-extra')], aplicar, direccionFicha);
    } else {
        fichaPintada = codigo;
        aplicar();
    }
    const modo = codigo ? 'producto' : 'general';
    if (modo === modoPintado) return;
    modoPintado = modo;
    // El general se pinta justo después (en el mismo cuadro), así que se puede animar ya.
    aparecer(codigo
        ? [$('prod-bolsa'), $('prod-ficha-datos'), ...$('prod-ficha-kpis').children, $('prod-ficha-balanza'), $('prod-ficha-extra')]
        : [$('prod-ficha-datos'), ...$('prod-general-contenido').children]);
}

function pintarFichaAhora(lista) {
    const codigo = perfilAbierto;
    const admin = esAdmin();
    const ts = codigo ? trabajos.filter(t => t.codigo === codigo) : [];
    const e = estadisticasUh(ts);
    const obj = codigo ? objetivosCalc.get(codigo) || null : null;
    const m = codigo ? medidaProducto(codigo) : null;
    const p = codigo ? productosDocs.get(codigo) || {} : {};
    const quienCuando = t => t ? `${esc(t.operario)} · ${esc(t.maquina)} · ${fechaCorta(t.ms)}` : '';
    const dato = (etiqueta, valor) => `<span><small>${etiqueta}</small>${valor || '—'}</span>`;
    const kpi = (titulo, valor, nota = '', color = '') => `<div class="hor-kpi"${color ? ` style="--kpi:${color}"` : ''}><span>${titulo}</span><strong>${valor}</strong>${nota ? `<small>${nota}</small>` : ''}</div>`;
    const operarios = [...new Set(ts.map(t => t.operario))];
    const maquinas = [...new Set(ts.map(t => t.maquina))];
    const niveles = ['record', 'verde', 'amarillo', 'rojo'].map(n => [n, ts.filter(t => t.rend?.nivel === n).length]);
    const posicion = codigo ? ordenProductosVisible.indexOf(codigo) : -1;
    const selector = `<div class="hor-selector-operario">
            <button type="button" class="hor-selector-flecha" data-ficha-mover="-1" title="Producto anterior de la lista" aria-label="Producto anterior" ${posicion === 0 ? 'disabled' : ''}><i class="bi bi-chevron-left"></i></button>
            <div class="hor-selector-nombre prod-ficha-nombre" data-ficha-buscar title="Buscar un producto con la lupa">
                <h4>${codigo ? textoMedida(m) : 'Elegí un producto'}</h4>
                <i class="bi bi-search" aria-hidden="true"></i>
            </div>
            <button type="button" class="hor-selector-flecha" data-ficha-mover="1" title="Producto siguiente de la lista" aria-label="Producto siguiente" ${codigo && posicion >= ordenProductosVisible.length - 1 ? 'disabled' : ''}><i class="bi bi-chevron-right"></i></button>
        </div>`;
    // Botones arriba a la derecha (encima del reloj)
    $('prod-ficha-acciones').innerHTML = `
            <button type="button" class="btn btn-sm btn-outline-secondary" data-accion="todos" title="Ver la tabla con todos los productos"><i class="bi bi-table me-1"></i>Todos los productos</button>
            ${admin && codigo ? '<button type="button" class="btn btn-sm btn-outline-primary" data-accion="editar"><i class="bi bi-pencil me-1"></i>Editar</button>' : ''}
            ${admin ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-accion="nuevo"><i class="bi bi-plus-lg me-1"></i>Nuevo</button>' : ''}
            ${codigo ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-accion="cerrar" title="Cerrar la ficha y volver al general"><i class="bi bi-x-lg"></i></button>' : ''}`;
    $('prod-perfil').classList.toggle('con-producto', !!codigo);

    // Bolsa 3D a la izquierda (solo con un producto elegido)
    const visor = $('prod-bolsa');
    visor.hidden = !codigo;
    if (codigo) {
        const brillo = mostrarBolsa($('prod-bolsa-lienzo'), { clave: codigo, ancho: m?.ancho, largo: m?.largo, tipo: p.tipoBolsa || 'lisa', color: p.colorBolsa || 'transparente' });
        visor.classList.toggle('sin-3d', !brillo);
        if (brillo) visor.style.setProperty('--brillo', brillo);
    }

    if (!codigo) {
        $('prod-ficha-datos').innerHTML = `<div class="hor-perfil-cabecera">
            <span class="hor-avatar hor-avatar-grande prod-ficha-avatar"><i class="bi bi-box-seam"></i></span>
            <div class="hor-perfil-datos">${selector}
                <div class="hor-perfil-info"><span class="text-muted">Buscalo con la lupa 🔍 de arriba (código o medida), pasá con las flechas o abrí "Todos los productos". Mientras tanto se ve el general.</span></div>
            </div></div>`;
        $('prod-ficha-extra').hidden = true;
        $('prod-ficha-kpis').hidden = true;
        $('prod-ficha-balanza').hidden = true;
        return;
    }

    const notaObjetivo = !obj ? 'Todavía sin cortes con tiempo medido: escribí uno para fijarlo a mano.'
        : obj.modo === 'M' ? `Puesto a mano el ${fechaCorta(obj.desde)}.`
        : p.objetivoManual ? `Un corte superó el objetivo puesto a mano: ${quienCuando(obj.ref)}.`
        : `Récord: ${quienCuando(obj.ref)}.`;
    const valorObjetivo = obj ? Math.round(obj.uh) : '';
    const objetivoHtml = admin
        ? `<input type="text" inputmode="numeric" id="prod-objetivo-manual" class="prod-objetivo-input" value="${esc(valorObjetivo)}" placeholder="—" data-valor="${esc(valorObjetivo)}" title="Escribí el objetivo y apretá Enter: pasa a ser M (puesto a mano)" aria-label="Objetivo por hora">`
        : `<strong class="prod-objetivo-input">${obj ? num(obj.uh) : '—'}</strong>`;

    $('prod-ficha-datos').innerHTML = `
        <div class="hor-perfil-cabecera">
            <div class="hor-perfil-datos">${selector}
                <div class="hor-perfil-info">${[
                    dato('Código', esc(codigo)),
                    p.nombre ? dato('Nombre', esc(p.nombre)) : '',
                    dato('Origen', p.origen === 'manual' ? 'Cargado a mano' : productosDocs.has(codigo) ? 'Lo creó la carga' : 'Solo en trabajos'),
                    dato('Operarios', esc(operarios.join(', '))),
                    dato('Máquinas', esc(maquinas.join(', '))),
                ].join('')}</div>
            </div>
        </div>
        <div class="hor-perfil prod-ficha-pie">
            <div class="prod-ficha-objetivo">
                <small>Objetivo por hora ${chipModo(obj?.modo)}</small>
                <div class="prod-ficha-objetivo-fila">
                    ${objetivoHtml}<span class="prod-ficha-unidad">u/h</span>
                    ${admin && p.objetivoManual ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-accion="automatico" title="Vuelve al objetivo automático: el máximo que se cortó"><i class="bi bi-arrow-counterclockwise me-1"></i>Restablecer</button>' : ''}
                </div>
                <small>${esc(notaObjetivo)}</small>
            </div>
            <div class="prod-ficha-objetivo">
                <small>Objetivo del turno de ${HORAS_TURNO} h</small>
                <div class="prod-ficha-objetivo-fila"><strong class="prod-objetivo-input">${obj ? num(obj.uh * HORAS_TURNO) : '—'}</strong><span class="prod-ficha-unidad">u</span></div>
                <small>objetivo por hora × ${HORAS_TURNO}</small>
            </div>
        </div>`;

    $('prod-ficha-extra').hidden = false;
    $('prod-ficha-kpis').hidden = false;
    $('prod-ficha-balanza').hidden = false;
    pintarBalanza($('prod-ficha-balanza'), lista.filter(t => t.codigo === codigo), 'Este producto en el período elegido');
    $('prod-ficha-kpis').innerHTML = `
        ${kpi('Promedio por hora', e.prom ? `${num(e.prom)} u/h` : '—', e.prom ? `≈ ${num(e.prom * HORAS_TURNO)} por turno de ${HORAS_TURNO} h` : '')}
        ${kpi('Máximo', e.max ? `${num(e.max.calc.uhObj)} u/h` : '—', quienCuando(e.max), '#f5c542')}
        ${kpi('Mínimo', e.min ? `${num(e.min.calc.uhObj)} u/h` : '—', quienCuando(e.min), '#ff8a8a')}
        ${kpi('Veces cortado', num(e.cortes), e.cortes ? `primera ${fechaCorta(e.primero)} · última ${fechaCorta(e.ultimo)}` : '')}
        ${kpi('Unidades', num(e.unidades), e.kg ? `${num(e.kg)} kg · scrap ${num(e.scrap / e.kg * 100, 1)} %` : '')}
        ${kpi('Rendimiento promedio', e.rendProm !== null ? `${num(e.rendProm)} %` : '—', niveles.map(([n, c]) => `${chipNivel(n)} ${c}`).join(' '))}`;
    $('prod-ficha-historial').innerHTML = `<div class="card prod-card-grupos mb-3"><div class="card-header prod-grupos-cabecera"><b>Cada vez que se cortó</b><small class="text-muted ms-auto">Toda la historia del producto (no usa los filtros). u/h con los descansos fichados descontados.</small></div>
        <div class="table-responsive prod-grupos-scroll"><table class="table table-sm table-hover mb-0 prod-tabla">${tablaTrabajos('perfHist', filasTrabajos(ts, enCurso.filter(t => t.codigo === codigo)), false)}</table></div></div>`;
}

// ---------- Vista Trabajos y rendimiento ----------
function filasTrabajos(lista, abiertos) {
    const ahora = Date.now();
    const cerradas = lista.map(t => ({
        id: t.id, abierto: false, inicio: t.iniMs ?? t.ms, fin: t.ms, maquina: t.maquina, operario: t.operario, codigo: t.codigo,
        m: t.m, medida: claveMedida(t.m), unidades: t.unidades_producidas, minutos: t.calc.minutosObj, uh: t.calc.uhObj,
        obj: t.rend?.obj?.uh ?? null, modo: t.rend?.obj?.modo || null, pct: t.rend?.pct ?? null, nivel: t.rend?.nivel || 'sinTiempo',
        just: String(t.justificacion || ''), justPor: t.justificadoPor || '', viejo: t.iniMs === null,
    }));
    const abiertas = abiertos.map(t => {
        const fin = t.estado === 'detenido' && t.detenidoMs ? t.detenidoMs : ahora;
        const obj = objetivosCalc.get(t.codigo) || null;
        return {
            id: t.id, abierto: true, inicio: t.inicioMs, fin, maquina: t.maquina, operario: t.operario, codigo: t.codigo,
            m: medidaDe(t), medida: claveMedida(medidaDe(t)), unidades: null, minutos: (fin - t.inicioMs) / 60000, uh: null,
            obj: obj?.uh ?? null, modo: obj?.modo || null, pct: null, nivel: t.estado === 'detenido' ? 'detenido' : 'abierto', just: '', justPor: '',
        };
    });
    return [...abiertas, ...cerradas];
}
function tablaTrabajos(tabla, filas, conCodigo = true) {
    const admin = esAdmin();
    const th = (c, t, cl) => thOrden(tabla, c, t, cl);
    const MAX = 400;
    const ordenadas = ordenarFilas(filas, ordenes[tabla]);
    const cuerpo = ordenadas.slice(0, MAX).map(f => `<tr class="${f.nivel === 'record' ? 'prod-fila-record' : ''}">
        <td>${chipNivel(f.nivel, f.pct)}</td>
        <td>${fechaCorta(f.inicio)}</td>
        <td class="text-muted">${f.viejo ? `fin ${horaCorta(f.fin)}` : `${horaCorta(f.inicio)}–${f.nivel === 'abierto' ? 'ahora' : horaCorta(f.fin)}`}</td>
        <td>${esc(f.maquina)}</td><td>${esc(f.operario)}</td>
        ${conCodigo ? `<td><a href="#" data-producto="${esc(f.codigo)}">${esc(f.codigo)}</a></td><td>${textoMedida(f.m)}</td>` : ''}
        <td class="text-end">${f.unidades === null ? '—' : num(f.unidades)}</td>
        <td class="text-end">${f.minutos ? duracionTexto(f.minutos * 60000) : '—'}</td>
        <td class="text-end"><b>${num(f.uh)}</b></td>
        <td class="text-end">${num(f.obj)}${chipModo(f.modo)}</td>
        <td>${f.abierto ? '' : admin
            ? `<input type="text" class="form-control form-control-sm prod-just" data-just="${esc(f.id)}" maxlength="300" placeholder="${['rojo', 'amarillo'].includes(f.nivel) ? 'Justificación…' : ''}" value="${esc(f.just)}" title="${esc(f.justPor ? `Escrita por ${f.justPor}` : '')}">`
            : `<span class="prod-just-texto">${esc(f.just)}</span>`}</td>
        ${admin ? `<td class="text-end">${f.abierto ? '' : `<button type="button" class="btn btn-sm btn-outline-danger py-0 px-1" data-borrar="${esc(f.id)}" title="Borrar este registro"><i class="bi bi-trash"></i></button>`}</td>` : ''}
    </tr>`).join('');
    return `<thead><tr>${th('pct', 'Rend.', '')}${th('inicio', 'Fecha', '')}<th>Horario</th>${th('maquina', 'Máquina', '')}${th('operario', 'Operario', '')}
        ${conCodigo ? `${th('codigo', 'Cód.', '')}${th('medida', 'Medida', '')}` : ''}
        ${th('unidades', 'Unidades')}${th('minutos', 'Tiempo')}${th('uh', 'u/h')}${th('obj', 'Objetivo')}<th>Justificación</th>${admin ? '<th></th>' : ''}</tr></thead>
        <tbody>${cuerpo || `<tr><td colspan="13" class="text-muted">No hay trabajos con este filtro.</td></tr>`}</tbody>
        ${ordenadas.length > MAX ? `<tfoot><tr><td colspan="13" class="text-muted small">Se muestran ${MAX} de ${num(ordenadas.length)}. Achicá el período o filtrá.</td></tr></tfoot>` : ''}`;
}
function abiertosFiltrados() {
    const f = leerFiltros();
    const hoy = isoDe(new Date());
    if ((f.hasta && f.hasta < hoy) || (f.desde && f.desde > hoy)) return [];
    return enCurso.filter(t => (!f.maquina || t.maquina === f.maquina) && (!f.operario || t.operario === f.operario)
        && coincideBusqueda({ codigo: t.codigo, m: medidaDe(t), medida: t.medida }, f.buscar));
}
function pintarVistaTrabajos(lista) {
    const todas = filasTrabajos(lista, abiertosFiltrados());
    const filtro = $('prod-rend-filtro').value;
    const sinJust = $('prod-rend-sin-justificar').checked;
    const cuenta = n => todas.filter(f => f.nivel === n).length;
    $('prod-rend-resumen').innerHTML = [['record', '🏆 Récord'], ['verde', 'Verde'], ['amarillo', 'Amarillo'], ['rojo', 'Rojo'], ['abierto', 'Abiertos']].map(([n, t]) => {
        const c = n === 'abierto' ? cuenta('abierto') + cuenta('detenido') : cuenta(n);
        return `<button type="button" data-filtro-rend="${n}" class="${filtro === n ? 'activo' : ''}"><span class="prod-nivel prod-nivel-${n}">${t}</span><b>${num(c)}</b></button>`;
    }).join('');
    const filas = todas.filter(f => {
        if (filtro === 'amarillo-rojo' ? !['amarillo', 'rojo'].includes(f.nivel)
            : filtro === 'abierto' ? !f.abierto
            : filtro && f.nivel !== filtro) return false;
        return !sinJust || (['amarillo', 'rojo'].includes(f.nivel) && !f.just.trim());
    });
    const u = configCarga.umbrales;
    $('prod-rend-nota').textContent = `Verde desde ${u.verde} %, amarillo desde ${u.amarillo} %, rojo abajo. Récord: más del 100 % (pasa a ser el objetivo). u/h con los descansos fichados descontados.`;
    $('prod-tabla-trabajos').innerHTML = tablaTrabajos('trabajos', filas);
}

async function guardarJustificacion(input) {
    const id = input.dataset.just;
    const texto = input.value.trim().slice(0, 300);
    const t = trabajos.find(x => x.id === id);
    if (!t || !esAdmin() || String(t.justificacion || '') === texto) return;
    try {
        await updateDoc(doc(getUserCollection('produccion'), id), { justificacion: texto, justificadoPor: state.usuario?.nombre || state.usuario?.usuario || '', justificadoEn: new Date() });
        t.justificacion = texto;
        showNotification(texto ? 'Justificación guardada.' : 'Justificación borrada.', 'success');
    } catch (e) {
        console.error('No se pudo guardar la justificación:', e);
        showAlert('No se pudo guardar la justificación. Revisá la conexión.', 'danger');
    }
}

// ---------- Objetivo manual y productos (solo administrador) ----------
const leerNumeroPanel = v => { const s = String(v ?? '').trim(); if (!s) return null; const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s); return Number.isFinite(n) ? n : NaN; };
async function fijarObjetivoManual(valor) {
    const codigo = perfilAbierto;
    if (!esAdmin() || !codigo) return;
    if (valor !== null && (!Number.isFinite(valor) || valor <= 0 || valor > 100000)) { render(); return showAlert('Escribí el objetivo en unidades por hora (un número mayor a 0).', 'danger'); }
    const actual = objetivosCalc.get(codigo);
    if (valor !== null && actual && Math.round(valor) === Math.round(actual.uh) && actual.modo === 'M') return;
    const datos = valor === null ? { objetivoManual: null, objetivoManualEn: null } : { objetivoManual: Math.round(valor), objetivoManualEn: Date.now() };
    if (!productosDocs.has(codigo)) {
        const m = medidaProducto(codigo);
        if (m) Object.assign(datos, { medida: `${m.ancho}x${m.largo}x${m.espesor}`, ...m, actualizadoEn: new Date(), actualizadoPor: state.usuario?.uid || '' });
    }
    try {
        await setDoc(doc(getUserCollection('produccionMedidas'), codigo), datos, { merge: true });
        showNotification(valor === null ? 'El objetivo vuelve a ser automático (el máximo que se cortó).' : `Objetivo fijado a mano: ${num(valor)} u/h.`, 'success');
    } catch (e) {
        console.error('No se pudo guardar el objetivo:', e);
        showAlert('No se pudo guardar. Revisá la conexión.', 'danger');
    }
}
let productoEditando = null;
function abrirProducto(codigo = null) {
    productoEditando = codigo;
    const p = codigo ? productosDocs.get(codigo) || {} : {};
    const m = codigo ? medidaProducto(codigo) : null;
    $('prod-producto-titulo').textContent = codigo ? `Producto ${codigo}` : 'Nuevo producto';
    $('prod-producto-codigo').value = codigo || '';
    $('prod-producto-codigo').readOnly = !!codigo;
    $('prod-producto-nombre').value = p.nombre || '';
    $('prod-producto-ancho').value = m ? String(m.ancho).replace('.', ',') : '';
    $('prod-producto-largo').value = m ? String(m.largo).replace('.', ',') : '';
    $('prod-producto-espesor').value = m ? String(m.espesor).replace('.', ',') : '';
    $('prod-producto-objetivo').value = p.objetivoManual || '';
    $('prod-producto-tipo').value = p.tipoBolsa || 'lisa';
    $('prod-producto-color').value = p.colorBolsa || 'transparente';
    $('prod-producto-eliminar').hidden = !codigo;
    bootstrap.Modal.getOrCreateInstance($('modalProducto')).show();
}
// Borra el producto del catálogo y, si tiene, todos sus trabajos registrados (si no, volvería a aparecer por ellos).
function eliminarProducto() {
    const codigo = productoEditando;
    if (!esAdmin() || !codigo) return;
    const abiertos = enCurso.filter(t => t.codigo === codigo);
    if (abiertos.length) return showAlert(`No se puede eliminar: hay ${abiertos.length === 1 ? 'un trabajo abierto' : `${abiertos.length} trabajos abiertos`} con el código ${esc(codigo)} (${abiertos.map(t => esc(t.maquina)).join(', ')}). Cerralos o borralos primero.`, 'danger');
    const ids = registros.filter(r => String(r.codigo) === codigo).map(r => r.id);
    const unidades = registros.filter(r => String(r.codigo) === codigo).reduce((s, r) => s + (Number(r.unidades_producidas) || 0), 0);
    bootstrap.Modal.getInstance($('modalProducto'))?.hide();
    showConfirm(`¿Eliminar definitivamente el producto <b>${esc(codigo)}</b> (${textoMedida(medidaProducto(codigo))})?<br><br>`
        + (ids.length ? `Se borran también sus <b>${num(ids.length)} trabajos registrados</b> (${num(unidades)} unidades): desaparecen de Producción, de los gráficos y de los rendimientos.<br><br>` : 'No tiene trabajos registrados.<br><br>')
        + 'No se puede deshacer.', async ok => {
        if (!ok) return;
        productosBorrados.add(codigo);
        try {
            for (let i = 0; i < ids.length; i += 450) {
                const lote = writeBatch(state.db);
                ids.slice(i, i + 450).forEach(id => lote.delete(doc(getUserCollection('produccion'), id)));
                await lote.commit();
            }
            await deleteDoc(doc(getUserCollection('produccionMedidas'), codigo));
            objetivoGuardado.delete(codigo);
            if (perfilAbierto === codigo) perfilAbierto = null;
            showNotification(`Producto ${codigo} eliminado${ids.length ? ` con sus ${num(ids.length)} trabajos` : ''}.`, 'success');
            render();
        } catch (e) {
            productosBorrados.delete(codigo);
            console.error('No se pudo eliminar el producto:', e);
            showAlert('No se pudo eliminar el producto. Revisá la conexión.', 'danger');
        }
    });
}
async function guardarProducto() {
    if (!esAdmin()) return;
    const codigo = $('prod-producto-codigo').value.trim();
    if (!/^\d{4}$/.test(codigo)) return showAlert('El código tiene que tener 4 números.', 'danger');
    if (!productoEditando && productosDocs.has(codigo)) return showAlert(`El código ${codigo} ya existe. Abrilo desde la lista para editarlo.`, 'danger');
    const [ancho, largo, espesor] = ['ancho', 'largo', 'espesor'].map(c => leerNumeroPanel($(`prod-producto-${c}`).value));
    if (![ancho, largo, espesor].every(n => Number.isFinite(n) && n > 0 && n <= 100000)) return showAlert('Completá ancho, largo y espesor (números mayores a 0).', 'danger');
    const objetivo = leerNumeroPanel($('prod-producto-objetivo').value);
    if (objetivo !== null && (!Number.isFinite(objetivo) || objetivo <= 0 || objetivo > 100000)) return showAlert('El objetivo tiene que ser un número de unidades por hora.', 'danger');
    const anterior = productosDocs.get(codigo) || {};
    const datos = {
        medida: `${ancho}x${largo}x${espesor}`, ancho, largo, espesor,
        nombre: $('prod-producto-nombre').value.trim().slice(0, 60),
        tipoBolsa: $('prod-producto-tipo').value, colorBolsa: $('prod-producto-color').value,
        actualizadoEn: new Date(), actualizadoPor: state.usuario?.uid || '',
    };
    if (objetivo === null) { if (anterior.objetivoManual) Object.assign(datos, { objetivoManual: null, objetivoManualEn: null }); }
    else if (Math.round(objetivo) !== anterior.objetivoManual) Object.assign(datos, { objetivoManual: Math.round(objetivo), objetivoManualEn: Date.now() });
    if (!productoEditando) datos.origen = 'manual';
    try {
        await setDoc(doc(getUserCollection('produccionMedidas'), codigo), datos, { merge: true });
        bootstrap.Modal.getInstance($('modalProducto'))?.hide();
        showNotification(productoEditando ? 'Producto guardado.' : `Producto ${codigo} creado. La web de carga ya completa su medida.`, 'success');
    } catch (e) {
        console.error('No se pudo guardar el producto:', e);
        showAlert('No se pudo guardar. Revisá la conexión.', 'danger');
    }
}

// La lupa de arriba ofrece la lista desplegable de productos (en la vista Productos).
function actualizarListaBuscador() {
    const buscador = state.elements.buscador;
    if (!buscador) return;
    let lista = $('prod-lista-productos');
    if (!lista) { lista = document.createElement('datalist'); lista.id = 'prod-lista-productos'; document.body.appendChild(lista); }
    if (state.currentActivePanel !== 'produccion') return;
    if (vista !== 'general') { buscador.removeAttribute('list'); buscador.placeholder = 'Código o medida (ej: 1045 o 45x60)'; return; }
    const opciones = todosLosCodigos().sort((a, b) => a.localeCompare(b, 'es', { numeric: true })).map(c => `<option value="${esc(textoProducto(c))} ·"></option>`).join('');
    if (lista.dataset.firma !== opciones) { lista.innerHTML = opciones; lista.dataset.firma = opciones; }
    buscador.setAttribute('list', 'prod-lista-productos');
    buscador.placeholder = 'Código o medida del producto…';
}
// Con la lupa: si lo escrito es un producto (elegido de la lista o un código completo), se abre su ficha.
function elegirDesdeBuscador(forzar = false) {
    if (state.currentActivePanel !== 'produccion' || vista !== 'general') return;
    const valor = state.elements.buscador?.value || '';
    const codigos = todosLosCodigos();
    let codigo = valor.match(/^\s*(\d{4})\s*·/)?.[1] || (/^\s*\d{4}\s*$/.test(valor) ? valor.trim() : null);
    if (!codigo && forzar) codigo = ordenProductosVisible[0] || null;
    if (codigo && codigos.includes(codigo) && codigo !== perfilAbierto) { elegirProducto(codigo, 1); renderPronto(); }
}
function moverFicha(paso) {
    const lista = ordenProductosVisible;
    if (!lista.length) return;
    const i = lista.indexOf(perfilAbierto);
    elegirProducto(lista[i < 0 ? (paso > 0 ? 0 : lista.length - 1) : Math.min(lista.length - 1, Math.max(0, i + paso))], paso);
    render();
}

function cambiarVista(nueva) {
    vista = nueva === 'trabajos' ? 'trabajos' : 'general';   // 'productos' quedó unida al general
    localStorage.setItem('prodVista', vista);
    render();
}

// ---------- Render general ----------
function llenarSelect(id, valores, todos) {
    const select = $(id);
    const actual = select.value;
    select.innerHTML = `<option value="">${todos}</option>` + valores.map(v => `<option>${esc(v)}</option>`).join('');
    select.value = valores.includes(actual) ? actual : '';
}

// Resumen de los filtros en el botón que los pliega ("Últimos 30 días · Rudra · Mañana").
function pintarResumenFiltros() {
    const f = leerFiltros();
    const periodo = $('prod-periodo');
    const fecha = iso => iso ? iso.split('-').reverse().slice(0, 2).join('/') : '…';
    const partes = [
        periodo.value ? periodo.selectedOptions[0].textContent : `${fecha(f.desde)} a ${fecha(f.hasta)}`,
        f.maquina, f.turno, f.operario, descontarDescansos() ? '' : 'con descansos',
    ].filter(Boolean);
    $('prod-btn-filtros').title = `Filtros: ${partes.join(' · ')}`;
    // Un puntito avisa que hay filtros distintos de los de siempre (últimos 30 días, todo, descontando descansos)
    $('prod-filtros-punto').hidden = periodo.value === '30' && !f.maquina && !f.turno && !f.operario && descontarDescansos();
    const abiertos = !$('prod-filtros').hidden;
    $('prod-btn-filtros').setAttribute('aria-expanded', String(abiertos));
}

function render() {
    if (state.currentActivePanel !== 'produccion') return;
    pintarResumenFiltros();
    llenarSelect('prod-maquina', maquinasPresentes(), 'Todas');
    llenarSelect('prod-turno', nombreTurnos(), 'Todos');
    llenarSelect('prod-operario', [...new Set(registros.map(r => r.operario).filter(Boolean))].sort((a, b) => a.localeCompare(b)), 'Todos');
    $('prod-btn-config').hidden = !esAdmin();
    $('prod-btn-etiquetas').hidden = !esAdmin();
    sincronizarOperarios();
    pintarAvisoConfig();
    pintarEnCurso();
    document.querySelectorAll('#prod-vistas [data-vista]').forEach(b => b.classList.toggle('active', b.dataset.vista === vista));
    $('prod-vista-general').hidden = vista !== 'general';
    $('prod-vista-trabajos').hidden = vista !== 'trabajos';
    $('panel-produccion').classList.toggle('prod-cargando', !cargado);
    if (!cargado) return;
    calcularTrabajos();
    calcularObjetivos();
    sincronizarObjetivos();
    const lista = filtrar();
    $('prod-estado').textContent = registros.length
        ? `${num(lista.length)} de ${num(trabajos.length)} trabajos. Las horas van del inicio al cierre de cada trabajo${descontarDescansos() ? ', sin los descansos fichados' : ', con los descansos incluidos'}.`
        : 'Todavía no hay registros de producción. Se cargan desde la web de carga (produccion.html).';
    actualizarListaBuscador();
    if (vista === 'trabajos') return pintarVistaTrabajos(lista);
    // General y productos: con un producto elegido se ve su ficha; si no, el general.
    if (perfilAbierto && !todosLosCodigos().includes(perfilAbierto)) perfilAbierto = null;
    pintarProductos(lista);
    pintarPerfil(lista);
    $('prod-general-contenido').hidden = !!perfilAbierto;
    if (perfilAbierto) return;
    pintarBalanza($('prod-balanza'), lista, 'Producción del período contra el objetivo');
    pintarKpis(resumir(lista));
    pintarMaquinas(lista);
    pintarGraficos(lista);
    pintarTablasChicas(lista);
    pintarGrupos(lista);
}
function renderPronto() {
    clearTimeout(temporizadorRender);
    // No se redibuja mientras se escribe una justificación o un objetivo (se perdería lo escrito).
    const activo = document.activeElement;
    if (activo && activo.closest?.('#panel-produccion') && activo.matches('.prod-just, #prod-objetivo-manual')) {
        temporizadorRender = setTimeout(renderPronto, 800);
        return;
    }
    temporizadorRender = setTimeout(render, 150);
}

function fijarPeriodo(valor) {
    const hoy = new Date();
    let desde = '', hasta = isoDe(hoy);
    if (valor === 'hoy') desde = hasta;
    else if (/^\d+$/.test(valor)) { const d = new Date(hoy); d.setDate(d.getDate() - Number(valor) + 1); desde = isoDe(d); }
    else if (valor === 'mes') desde = isoDe(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
    else if (valor === 'mesAnterior') { desde = isoDe(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)); hasta = isoDe(new Date(hoy.getFullYear(), hoy.getMonth(), 0)); }
    else if (valor === 'todo') hasta = '';
    else return;
    $('prod-desde').value = desde; $('prod-hasta').value = hasta;
}

function exportarCsv() {
    const lista = filtrar();
    const filas = [['Fecha', 'Inicio', 'Fin', 'Jornada', 'Turno', 'Máquina', 'Operario', 'Código', 'Ancho cm', 'Largo cm', 'Espesor mic', 'Unidades', 'Minutos', 'Descanso min', 'u/h', 'Tiempo medido', 'Producción kg', 'Scrap kg']];
    for (const t of lista) filas.push([t.fecha, t.iniMs !== null ? horaCorta(t.iniMs) : '', horaCorta(t.ms), t.calc.fechaJornada, t.calc.turno, t.maquina, t.operario, t.codigo,
        t.m?.ancho ?? '', t.m?.largo ?? '', t.m?.espesor ?? '', t.unidades_producidas,
        t.calc.minutos ? Math.round(t.calc.minutos) : '', Math.round(t.calc.minutosDescanso) || '', t.calc.uh ? Math.round(t.calc.uh) : '',
        textoFuente(t) + (t.calc.minutosDescanso >= 1 ? (t.calc.descontado ? ' (sin descanso)' : ' (con descanso)') : ''),
        t.calc.kg.toFixed(2), t.calc.scrap]);
    const csv = '﻿' + filas.map(f => f.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `produccion_${$('prod-desde').value || 'inicio'}_${$('prod-hasta').value || 'hoy'}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Operarios y máquinas de la carga (solo administrador) ----------
// La web de carga muestra exactamente los operarios y máquinas habilitados acá. Los operarios salen de
// Personal: si alguno se desactiva, se borra o cambia de nombre, la lista de la carga se actualiza sola
// (la hace la PC del administrador al abrir este panel, porque la web de carga no puede leer Personal).
let configLeida = false, ultimaSincronizacion = '';
function sincronizarOperarios() {
    if (!esAdmin() || !configLeida || !(state.operariosData || []).length || !configCarga.operarios.length) return;
    const personal = state.operariosData;
    const porNombre = new Map(personal.map(p => [normalizar(p.nombre), p]));
    const nuevos = [];
    for (const o of configCarga.operarios) {
        const persona = o.id ? personal.find(p => p.id === o.id) : porNombre.get(normalizar(o.nombre));
        if (!persona) { if (!o.id) nuevos.push(o); continue; }   // borrado de Personal: se saca (los nombres sueltos viejos se dejan)
        if (persona.activo === false) continue;                   // desactivado: se saca
        if (!nuevos.some(n => n.id === persona.id)) nuevos.push({ id: persona.id, nombre: String(persona.nombre).slice(0, 40) });
    }
    const antes = JSON.stringify(configCarga.operarios), despues = JSON.stringify(nuevos);
    if (antes === despues || despues === ultimaSincronizacion) return;
    ultimaSincronizacion = despues;
    const sacados = configCarga.operarios.filter(o => !nuevos.some(n => (o.id && n.id === o.id) || n.nombre === o.nombre)).map(o => o.nombre);
    setDoc(doc(getUserCollection('configuracion'), 'produccion'), { operarios: nuevos }, { merge: true })
        .then(() => showNotification(sacados.length
            ? `Web de carga: se sacó a ${sacados.join(', ')} (ya no está activo en Personal).`
            : 'Web de carga: se actualizaron los nombres de los operarios según Personal.', 'info'))
        .catch(e => console.error('No se pudo actualizar la lista de operarios de la carga:', e));
}

function pintarAvisoConfig() {
    const aviso = $('prod-aviso-config');
    if (!aviso) return;
    const falta = [!configCarga.operarios.length && 'operarios', !configCarga.maquinas.length && 'máquinas'].filter(Boolean);
    aviso.hidden = !configLeida || !falta.length;
    aviso.innerHTML = `<i class="bi bi-exclamation-triangle me-1"></i>La web de carga no tiene ${falta.join(' ni ')} habilitados, así que no se puede abrir ningún trabajo.
        ${esAdmin() ? 'Elegilos en <b>Operarios y máquinas</b>.' : 'Pedile al administrador que los elija.'}`;
}

function abrirConfig() {
    $('prod-config-maquinas').value = configCarga.maquinas.join('\n');
    $('prod-config-verde').value = configCarga.umbrales.verde;
    $('prod-config-amarillo').value = configCarga.umbrales.amarillo;
    $('prod-config-buscar').value = '';
    pintarOperariosConfig(new Set(configCarga.operarios.map(o => o.id).filter(Boolean)));
    bootstrap.Modal.getOrCreateInstance($('modalProduccionConfig')).show();
}
function pintarOperariosConfig(elegidos) {
    const q = normalizar($('prod-config-buscar').value);
    const personal = (state.operariosData || []).filter(o => o.activo !== false)
        .sort((a, b) => String(a.puesto || '').localeCompare(String(b.puesto || '')) || String(a.nombre).localeCompare(String(b.nombre)));
    $('prod-config-operarios').innerHTML = personal.map(o => `
        <label class="form-check" ${q && !normalizar(`${o.nombre} ${o.puesto}`).includes(q) ? 'hidden' : ''}>
            <input type="checkbox" class="form-check-input" value="${esc(o.id)}" ${elegidos.has(o.id) ? 'checked' : ''}>
            ${esc(o.nombre)} <small class="text-muted">${esc(o.puesto || '')}</small>
        </label>`).join('') || '<div class="text-muted">No hay personal cargado en el Control Horario.</div>';
}
async function guardarConfig() {
    const maquinas = [...new Set($('prod-config-maquinas').value.split('\n').map(s => s.trim()).filter(Boolean))];
    const ids = [...$('prod-config-operarios').querySelectorAll('input:checked')].map(i => i.value);
    const operarios = ids.map(id => state.operariosData.find(o => o.id === id)).filter(Boolean).map(o => ({ id: o.id, nombre: o.nombre }));
    if (!maquinas.length) return showAlert('Cargá al menos una máquina.', 'danger');
    if (!operarios.length) return showAlert('Elegí al menos un operario.', 'danger');
    if (maquinas.some(m => m.length > 40) || operarios.some(o => o.nombre.length > 40)) return showAlert('Los nombres pueden tener hasta 40 letras.', 'danger');
    const verde = leerNumeroPanel($('prod-config-verde').value), amarillo = leerNumeroPanel($('prod-config-amarillo').value);
    if (![verde, amarillo].every(n => Number.isFinite(n) && n > 0 && n <= 100) || amarillo > verde) {
        return showAlert('Rendimiento: el verde y el amarillo van de 1 a 100 %, y el amarillo no puede ser mayor que el verde.', 'danger');
    }
    try {
        await setDoc(doc(getUserCollection('configuracion'), 'produccion'), { operarios, maquinas, umbrales: { verde, amarillo } }, { merge: true });
        bootstrap.Modal.getInstance($('modalProduccionConfig'))?.hide();
        showNotification('Listo: la web de carga ya muestra estos operarios y máquinas.', 'success');
    } catch (e) {
        console.error('No se pudo guardar la configuración de producción:', e);
        showAlert('No se pudo guardar. Revisá la conexión.', 'danger');
    }
}

// ---------- Inicio ----------
function escuchar() {
    if (escuchando) return;
    escuchando = true;
    onSnapshot(getUserCollection('produccion'), snap => {
        registros = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => r.fechaISO && r.unidades_producidas > 0);
        cargado = true;
        renderPronto();
    }, error => {
        console.error('Error leyendo producción:', error);
        $('prod-estado').textContent = 'No se pudo leer la producción (¿falta publicar las reglas de Firestore?).';
    });
    onSnapshot(getUserCollection('produccionEnCurso'), snap => {
        enCurso = snap.docs.map(d => {
            const t = d.data({ serverTimestamps: 'estimate' });
            return { ...t, id: d.id, inicioMs: msDe(t.inicio) ?? Date.now(), detenidoMs: msDe(t.detenidoEn) };
        });
        pintarEnCurso();
        if (vista === 'trabajos') renderPronto();
        clearInterval(relojEnCurso);
        if (enCurso.length) relojEnCurso = setInterval(() => {
            if (state.currentActivePanel !== 'produccion') return;
            pintarEnCurso();
            if (vista === 'trabajos') renderPronto();
        }, 30000);
    }, error => console.error('Error leyendo trabajos abiertos:', error));
    onSnapshot(getUserCollection('configuracion'), snap => {
        const horario = snap.docs.find(d => d.id === 'controlHorario')?.data();
        turnosConfig = Array.isArray(horario?.turnos) && horario.turnos.length ? horario.turnos : TURNOS_POR_DEFECTO;
        const carga = snap.docs.find(d => d.id === 'produccion')?.data() || {};
        configCarga = {
            operarios: (Array.isArray(carga.operarios) ? carga.operarios : []).map(o => typeof o === 'string' ? { id: null, nombre: o } : o),
            maquinas: Array.isArray(carga.maquinas) ? carga.maquinas : [],
            umbrales: Number.isFinite(carga.umbrales?.verde) && Number.isFinite(carga.umbrales?.amarillo) && carga.umbrales.amarillo <= carga.umbrales.verde
                ? { verde: carga.umbrales.verde, amarillo: carga.umbrales.amarillo } : { verde: 95, amarillo: 85 },
        };
        configLeida = true;
        renderPronto();
    }, error => console.error('Error leyendo configuración de producción:', error));
    onSnapshot(getUserCollection('produccionMedidas'), snap => {
        productosDocs = new Map(snap.docs.map(d => [d.id, d.data()]));
        productosLeidos = true;
        renderPronto();
    }, error => console.error('Error leyendo productos:', error));
}

function iniciarUnaVez() {
    if (iniciado) return;
    iniciado = true;
    fijarPeriodo('30');
    $('prod-periodo').value = '30';
    ['prod-desde', 'prod-hasta'].forEach(id => $(id).addEventListener('change', () => { $('prod-periodo').value = ''; renderPronto(); }));
    $('prod-periodo').addEventListener('change', e => { fijarPeriodo(e.target.value); renderPronto(); });
    ['prod-maquina', 'prod-turno', 'prod-operario', 'prod-agrupar', 'prod-varias-maquinas'].forEach(id => $(id).addEventListener('change', () => { grupoAbierto = null; renderPronto(); }));
    // La lupa de arriba busca por código o medida (la escucha general ya redibuja el panel).
    state.elements.buscador?.addEventListener('input', () => { if (state.currentActivePanel === 'produccion') { grupoAbierto = null; elegirDesdeBuscador(); } });
    state.elements.buscador?.addEventListener('keydown', e => { if (e.key === 'Enter' && state.currentActivePanel === 'produccion') elegirDesdeBuscador(true); });
    $('prod-btn-csv').addEventListener('click', exportarCsv);
    $('prod-btn-config').addEventListener('click', abrirConfig);
    $('prod-config-guardar').addEventListener('click', guardarConfig);
    $('prod-config-buscar').addEventListener('input', () => {
        const elegidos = new Set([...$('prod-config-operarios').querySelectorAll('input:checked')].map(i => i.value));
        pintarOperariosConfig(elegidos);
    });
    const descanso = $('prod-descanso');
    descanso.checked = localStorage.getItem('prodDescontarDescansos') !== 'no';
    descanso.addEventListener('change', () => {
        localStorage.setItem('prodDescontarDescansos', descanso.checked ? 'si' : 'no');
        renderPronto();
    });
    // Vistas, productos y trabajos
    $('prod-vistas').addEventListener('click', e => {
        const b = e.target.closest('[data-vista]');
        if (b) cambiarVista(b.dataset.vista);
    });
    $('prod-rend-filtro').addEventListener('change', renderPronto);
    $('prod-rend-sin-justificar').addEventListener('change', renderPronto);
    $('prod-btn-nuevo-producto').addEventListener('click', () => { bootstrap.Modal.getInstance($('modalProductos'))?.hide(); abrirProducto(null); });
    $('prod-producto-guardar').addEventListener('click', guardarProducto);
    $('prod-producto-eliminar').addEventListener('click', eliminarProducto);
    $('prod-btn-filtros').addEventListener('click', () => { $('prod-filtros').hidden = !$('prod-filtros').hidden; pintarResumenFiltros(); });
    // Ventana "Todos los productos": ordenar y elegir un producto (la ventana se cierra y se abre su ficha)
    $('modalProductos').addEventListener('click', e => {
        const orden = e.target.closest('[data-ordenar][data-tabla]');
        if (orden) {
            const campo = orden.dataset.ordenar, o = ordenes.productos;
            ordenes.productos = { campo, asc: o.campo === campo ? !o.asc : CAMPOS_TEXTO.includes(campo) };
            return render();
        }
        const fila = e.target.closest('[data-producto]');
        if (!fila) return;
        bootstrap.Modal.getInstance($('modalProductos'))?.hide();
        elegirProducto(fila.dataset.producto, 1);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        cambiarVista('general');
    });
    const panel = $('panel-produccion');
    panel.addEventListener('click', e => {
        const orden = e.target.closest('[data-ordenar][data-tabla]');
        if (orden) {
            const tabla = orden.dataset.tabla, campo = orden.dataset.ordenar;
            const o = ordenes[tabla];
            ordenes[tabla] = { campo, asc: o.campo === campo ? !o.asc : CAMPOS_TEXTO.includes(campo) };
            return render();
        }
        const filtroRend = e.target.closest('[data-filtro-rend]');
        if (filtroRend) {
            const sel = $('prod-rend-filtro');
            sel.value = sel.value === filtroRend.dataset.filtroRend ? '' : filtroRend.dataset.filtroRend;
            return render();
        }
        const borrar = e.target.closest('#prod-vista-trabajos [data-borrar], #prod-perfil [data-borrar]');
        if (borrar) return borrarRegistro(borrar.dataset.borrar);
        if (e.target.closest('.prod-just')) return;
        const producto = e.target.closest('[data-producto]');
        if (producto) { e.preventDefault(); elegirProducto(producto.dataset.producto, 1); window.scrollTo({ top: 0, behavior: 'smooth' }); return cambiarVista('general'); }
        const mover = e.target.closest('[data-ficha-mover]');
        if (mover) return moverFicha(Number(mover.dataset.fichaMover));
        if (e.target.closest('[data-ficha-buscar]')) {   // tocar el nombre abre la lupa
            if (!state.isSearchMode) state.elements.searchToggleButton?.click();
            return state.elements.buscador?.focus();
        }
        const accion = e.target.closest('#prod-perfil [data-accion]')?.dataset.accion;
        if (accion === 'editar') return abrirProducto(perfilAbierto);
        if (accion === 'nuevo') return abrirProducto(null);
        if (accion === 'todos') return bootstrap.Modal.getOrCreateInstance($('modalProductos')).show();
        if (accion === 'cerrar') { perfilAbierto = null; return render(); }
        if (accion === 'automatico') return fijarObjetivoManual(null);
    });
    panel.addEventListener('change', e => {
        if (e.target.matches('.prod-just')) guardarJustificacion(e.target);
        else if (e.target.id === 'prod-objetivo-manual') {
            // Escribir un número en el objetivo lo deja puesto a mano (M); vacío vuelve a como estaba.
            const valor = leerNumeroPanel(e.target.value);
            if (valor === null) { e.target.value = e.target.dataset.valor || ''; return; }
            fijarObjetivoManual(valor);
        }
    });
    panel.addEventListener('keydown', e => {
        if (e.key === 'Escape' && e.target.id === 'prod-objetivo-manual') { e.target.value = e.target.dataset.valor || ''; e.target.blur(); return; }
        if (e.key !== 'Enter') return;
        if (e.target.matches('.prod-just, #prod-objetivo-manual')) { e.preventDefault(); e.target.blur(); }
    });
    $('prod-en-curso').addEventListener('click', e => {
        const boton = e.target.closest('[data-borrar-en-curso]');
        if (boton) borrarEnCurso(boton.dataset.borrarEnCurso);
    });
    $('prod-tabla-grupos').addEventListener('click', e => {
        const borrar = e.target.closest('[data-borrar]');
        if (borrar) return borrarRegistro(borrar.dataset.borrar);
        if (e.target.closest('.prod-detalle')) return;
        const encabezado = e.target.closest('[data-orden]');
        if (encabezado) {
            const campo = encabezado.dataset.orden;
            orden = { campo, asc: orden.campo === campo ? !orden.asc : ['titulo'].includes(campo) };
            return render();
        }
        const fila = e.target.closest('[data-grupo]');
        if (fila) { grupoAbierto = grupoAbierto === fila.dataset.grupo ? null : fila.dataset.grupo; render(); }
    });
}

export function renderizarProduccionPanel() {
    iniciarUnaVez();
    escuchar();
    render();
}
