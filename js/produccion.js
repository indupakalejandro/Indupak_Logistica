// js/produccion.js — Panel Producción: análisis de lo cargado en produccion.html.
//
// Cada registro es un trabajo terminado. Las horas de cada trabajo:
//  · Trabajos nuevos: el operario lo abre y lo cierra en la web de carga → desde el inicio hasta el fin.
//  · Registros viejos (antes de abrir/cerrar): desde el registro anterior de la misma máquina o,
//    si es el primero del turno, desde la entrada fichada del operario en el Control Horario.
//  Los descansos fichados que caen en el medio se descuentan o no, según el interruptor "Descontar descansos".
// Peso por unidad (g) = ancho(cm) × largo(cm) × espesor(micrones) × densidad 0,92 × 0,0002.
import { state } from './state.js';
import { getUserCollection, doc, setDoc, deleteDoc, onSnapshot } from './firebase.js';
import { showNotification, showAlert, showConfirm } from './ui.js';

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
let configCarga = { operarios: [], maquinas: [] };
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
        let minutos = null, minutosDescanso = 0;
        if (inicio !== null) {
            if (fichada) {
                for (const d of fichada.descansos) {
                    const solape = Math.min(d.hasta, r.ms) - Math.max(d.desde, inicio);
                    if (solape > 0) minutosDescanso += solape / 60000;
                }
            }
            minutos = (r.ms - inicio) / 60000 - (descontar ? minutosDescanso : 0);
            if (minutos < 1 || minutos > MAX_MINUTOS_TRABAJO) { minutos = null; fuente = fuente === 'medido' ? 'fuera' : ''; }
        }
        const jornada = fichada?.turno ? { turno: fichada.turno, fecha: fichada.fecha } : jornadaDeHora(r.fechaISO, r.hora);
        const kg = r.unidades_producidas * gramosPorUnidad(r.m) / 1000;
        r.calc = {
            minutos, fuente, minutosDescanso, descontado: descontar, sinFichada: !fichada,
            uh: minutos ? r.unidades_producidas / (minutos / 60) : null,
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
        buscar: normalizar($('prod-buscar').value).replace(/\s+/g, '').replace(/[×*]/g, 'x').replace(/,/g, '.'),
    };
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

// ---------- Render general ----------
function llenarSelect(id, valores, todos) {
    const select = $(id);
    const actual = select.value;
    select.innerHTML = `<option value="">${todos}</option>` + valores.map(v => `<option>${esc(v)}</option>`).join('');
    select.value = valores.includes(actual) ? actual : '';
}

function render() {
    if (state.currentActivePanel !== 'produccion') return;
    llenarSelect('prod-maquina', maquinasPresentes(), 'Todas');
    llenarSelect('prod-turno', nombreTurnos(), 'Todos');
    llenarSelect('prod-operario', [...new Set(registros.map(r => r.operario).filter(Boolean))].sort((a, b) => a.localeCompare(b)), 'Todos');
    $('prod-btn-config').hidden = !esAdmin();
    $('prod-btn-etiquetas').hidden = !esAdmin();
    sincronizarOperarios();
    pintarAvisoConfig();
    pintarEnCurso();
    if (!cargado) return;
    calcularTrabajos();
    const lista = filtrar();
    $('prod-estado').textContent = registros.length
        ? `${num(lista.length)} de ${num(trabajos.length)} trabajos. Las horas van del inicio al cierre de cada trabajo${descontarDescansos() ? ', sin los descansos fichados' : ', con los descansos incluidos'}.`
        : 'Todavía no hay registros de producción. Se cargan desde la web de carga (produccion.html).';
    pintarKpis(resumir(lista));
    pintarMaquinas(lista);
    pintarGraficos(lista);
    pintarTablasChicas(lista);
    pintarGrupos(lista);
}
function renderPronto() {
    clearTimeout(temporizadorRender);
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
    try {
        await setDoc(doc(getUserCollection('configuracion'), 'produccion'), { operarios, maquinas }, { merge: true });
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
        clearInterval(relojEnCurso);
        if (enCurso.length) relojEnCurso = setInterval(() => { if (state.currentActivePanel === 'produccion') pintarEnCurso(); }, 30000);
    }, error => console.error('Error leyendo trabajos abiertos:', error));
    onSnapshot(getUserCollection('configuracion'), snap => {
        const horario = snap.docs.find(d => d.id === 'controlHorario')?.data();
        turnosConfig = Array.isArray(horario?.turnos) && horario.turnos.length ? horario.turnos : TURNOS_POR_DEFECTO;
        const carga = snap.docs.find(d => d.id === 'produccion')?.data() || {};
        configCarga = {
            operarios: (Array.isArray(carga.operarios) ? carga.operarios : []).map(o => typeof o === 'string' ? { id: null, nombre: o } : o),
            maquinas: Array.isArray(carga.maquinas) ? carga.maquinas : [],
        };
        configLeida = true;
        renderPronto();
    }, error => console.error('Error leyendo configuración de producción:', error));
}

function iniciarUnaVez() {
    if (iniciado) return;
    iniciado = true;
    fijarPeriodo('30');
    $('prod-periodo').value = '30';
    ['prod-desde', 'prod-hasta'].forEach(id => $(id).addEventListener('change', () => { $('prod-periodo').value = ''; renderPronto(); }));
    $('prod-periodo').addEventListener('change', e => { fijarPeriodo(e.target.value); renderPronto(); });
    ['prod-maquina', 'prod-turno', 'prod-operario', 'prod-agrupar', 'prod-varias-maquinas'].forEach(id => $(id).addEventListener('change', () => { grupoAbierto = null; renderPronto(); }));
    $('prod-buscar').addEventListener('input', () => { grupoAbierto = null; renderPronto(); });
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
