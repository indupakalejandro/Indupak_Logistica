import { state } from './state.js';
import { getUserCollection, doc, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, query, where, getDocs, runTransaction } from './firebase.js';
import { showNotification, showAlert, showConfirm, parseCantidad, formatCantidad, panelHandlers, marcarBloqueListo } from './ui.js';
import { iniciarControlReloj, relojConfirmado, ahora, ahoraMs } from './reloj.js';
import { htmlAdjuntos, botonAdjuntos, refrescarAdjuntosAbiertos, eliminarAsistenciaConAdjuntos, prepararAdjuntos, problemaDelAdjunto } from './adjuntos.js';

// ---- Reglas del módulo ----
const CONFIG_HORARIO_POR_DEFECTO = {
    turnos: [
        { nombre: 'Mañana', entrada: '06:00' },
        { nombre: 'Tarde', entrada: '14:00' },
        { nombre: 'Noche', entrada: '22:00' }
    ],
    jornadaHs: 8,
    toleranciaMin: 0,
    // Hasta cuántos minutos antes de la entrada se considera que alguien ya viene para ese turno.
    anticipoMin: 60,
    // Las horas extra cuentan en bloques completos de esta cantidad de minutos: quedarse 20 min de más no suma.
    extrasFraccionMin: 60,
    // Una marca pasadas estas horas desde la entrada inicia el descanso; antes, es la salida.
    descansoDesdeHs: 4,
    descuentaDescanso: false,
    // Si no se marca la vuelta, el descanso se cierra solo pasados estos minutos (0: sin límite).
    descansoMaxMin: 50,
    // DNI / legajo de quienes autorizan una salida pasando su tarjeta enseguida de la huella del operario.
    autorizadoresSalida: [],
    // Los sábados la jornada termina a esta hora (vacío: el sábado es un día normal). Los domingos no se trabaja.
    sabadoHasta: '12:00',
    // null: se usan los feriados nacionales precargados. Una vez editados en Configuración, se guarda la lista.
    feriados: null
};

// Feriados nacionales de Argentina (ley 27.399), con los trasladables ya movidos al lunes según la ley.
// Se pueden quitar o agregar desde Configuración → Control Horario.
export const FERIADOS_NACIONALES = [
    ['2026-01-01', 'Año Nuevo'],
    ['2026-02-16', 'Carnaval'],
    ['2026-02-17', 'Carnaval'],
    ['2026-03-24', 'Día de la Memoria por la Verdad y la Justicia'],
    ['2026-04-02', 'Día del Veterano y de los Caídos en Malvinas'],
    ['2026-04-03', 'Viernes Santo'],
    ['2026-05-01', 'Día del Trabajador'],
    ['2026-05-25', 'Revolución de Mayo'],
    ['2026-06-15', 'Paso a la Inmortalidad del Gral. Güemes'],
    ['2026-06-20', 'Paso a la Inmortalidad del Gral. Belgrano'],
    ['2026-07-09', 'Día de la Independencia'],
    ['2026-08-17', 'Paso a la Inmortalidad del Gral. San Martín'],
    ['2026-10-12', 'Día del Respeto a la Diversidad Cultural'],
    ['2026-11-23', 'Día de la Soberanía Nacional'],
    ['2026-12-08', 'Inmaculada Concepción de María'],
    ['2026-12-25', 'Navidad'],
    ['2027-01-01', 'Año Nuevo'],
    ['2027-02-08', 'Carnaval'],
    ['2027-02-09', 'Carnaval'],
    ['2027-03-24', 'Día de la Memoria por la Verdad y la Justicia'],
    ['2027-03-26', 'Viernes Santo'],
    ['2027-04-02', 'Día del Veterano y de los Caídos en Malvinas'],
    ['2027-05-01', 'Día del Trabajador'],
    ['2027-05-25', 'Revolución de Mayo'],
    ['2027-06-20', 'Paso a la Inmortalidad del Gral. Belgrano'],
    ['2027-06-21', 'Paso a la Inmortalidad del Gral. Güemes'],
    ['2027-07-09', 'Día de la Independencia'],
    ['2027-08-16', 'Paso a la Inmortalidad del Gral. San Martín'],
    ['2027-10-11', 'Día del Respeto a la Diversidad Cultural'],
    ['2027-11-20', 'Día de la Soberanía Nacional'],
    ['2027-12-08', 'Inmaculada Concepción de María'],
    ['2027-12-25', 'Navidad']
].map(([fecha, nombre]) => ({ fecha, nombre }));

const ESTADOS = {
    sin_registrar: { label: 'Sin cargar', css: 'pendiente', icon: 'bi-hourglass-split' },
    presente: { label: 'A horario', css: 'presente', icon: 'bi-check-circle-fill' },
    tolerancia: { label: 'En tolerancia', css: 'tolerancia', icon: 'bi-hourglass-bottom' },
    tarde: { label: 'Llegada tarde', css: 'tarde', icon: 'bi-clock-fill' },
    falta_injustificada: { label: 'Falta injustificada', css: 'injustificada', icon: 'bi-x-circle-fill' },
    falta_justificada: { label: 'Falta justificada', css: 'justificada', icon: 'bi-file-earmark-check-fill' },
    franco: { label: 'Franco / Licencia', css: 'franco', icon: 'bi-cup-hot-fill' }
};

const AUSENCIAS = ['falta_injustificada', 'falta_justificada', 'franco'];
const esAusencia = estado => AUSENCIAS.includes(estado);
const esPresencia = estado => ['presente', 'tolerancia', 'tarde'].includes(estado);

// Cada tarjeta del reporte filtra el detalle día por día con una de estas reglas.
const FILTROS_REPORTE = {
    trabajados: { label: 'Días trabajados', coincide: r => esPresencia(r.estado) },
    extras: { label: 'Con horas extras', coincide: r => parseCantidad(r.horasExtras) > 0 },
    tolerancia: { label: 'En tolerancia', coincide: r => r.estado === 'tolerancia' },
    tarde: { label: 'Llegadas tarde', coincide: r => r.estado === 'tarde' },
    falta_injustificada: { label: 'Faltas injustificadas', coincide: r => r.estado === 'falta_injustificada' },
    falta_justificada: { label: 'Faltas justificadas', coincide: r => r.estado === 'falta_justificada' },
    franco: { label: 'Francos / Licencias', coincide: r => r.estado === 'franco' },
    salidas: { label: 'Con salidas en la jornada', coincide: r => salidasDe(r).length > 0 }
};

// Por qué alguien se va durante la jornada.
const MOTIVOS_SALIDA = {
    personal: 'Problemas personales',
    salud: 'Se sintió mal',
    medico: 'Turno médico / trámite',
    autorizada: 'Autorizada / tarea externa',
    otro: 'Otro motivo'
};

// ---- Estado interno de la vista ----
const operariosRegistrando = new Set();
let filtroReporte = '';
let configHorario = CONFIG_HORARIO_POR_DEFECTO;
let asistenciaGuardada = [];
let configCargada = false;
let personalCargado = false;
let asistenciaCargada = false;
let guardandoOperario = false;
let fechaJornadaMostrada = '';
let asistenciaNueva = null;
let mesCalendario = '';
let mesesCalendario = [];

// ---- Helpers de fecha y hora ----
const modulo = (valor, base) => ((valor % base) + base) % base;

function fechaISO(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parsearFecha(fechaStr) {
    const [y, m, d] = fechaStr.split('-').map(Number);
    return new Date(y, m - 1, d, 12, 0, 0);
}

function sumarDias(fechaStr, dias) {
    const date = parsearFecha(fechaStr);
    date.setDate(date.getDate() + dias);
    return fechaISO(date);
}

export function formatearFechaTexto(fechaStr) {
    if (!fechaStr) return '';
    const date = parsearFecha(fechaStr);
    const dias = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const meses = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    return `${dias[date.getDay()]}, ${date.getDate()} de ${meses[date.getMonth()]} de ${date.getFullYear()}`;
}

export function formatearFechaCorta(fechaStr) {
    if (!fechaStr) return '';
    const date = parsearFecha(fechaStr);
    const diasCortos = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const dia = String(date.getDate()).padStart(2, '0');
    const mes = String(date.getMonth() + 1).padStart(2, '0');
    return `${diasCortos[date.getDay()]} ${dia}/${mes}/${date.getFullYear()}`;
}

function aMinutos(hhmm) {
    if (!hhmm) return NaN;
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
}

function desdeMinutos(min) {
    const total = modulo(min, 1440);
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function formatearMinutos(min) {
    const total = Math.round(min);
    if (total < 60) return `${total} min`;
    const resto = total % 60;
    return resto ? `${Math.floor(total / 60)} h ${resto} min` : `${Math.floor(total / 60)} h`;
}

// Las horas se guardan con decimales (7.67) pero se muestran en formato reloj: 7:40.
export function horaReloj(horas) {
    const totalMin = Math.round(parseCantidad(horas) * 60);
    return `${Math.floor(totalMin / 60)}:${String(totalMin % 60).padStart(2, '0')}`;
}
const horasTexto = horas => `${horaReloj(horas)} h`;

// Las horas extra van en bloques enteros: se muestran como unidades (1h, 2h, 6h). Si alguien cargó una fracción a mano, en formato reloj.
export function horasExtraTexto(horas) {
    const valor = parseCantidad(horas);
    return Number.isInteger(valor) ? `${valor}h` : `${horaReloj(valor)} h`;
}

// Acepta "7:40", "7.5" o "7,5" y devuelve horas con decimales para guardar.
function leerHoraReloj(texto) {
    const valor = String(texto || '').trim();
    const reloj = valor.match(/^(\d{1,3}):(\d{1,2})$/);
    if (reloj) return Number((Number(reloj[1]) + Math.min(59, Number(reloj[2])) / 60).toFixed(4));
    return parseCantidad(valor);
}

// ---- Turnos ----
// Cada turno "es dueño" del tiempo que va desde un rato antes de su entrada hasta ese mismo rato antes del turno siguiente.
// Antes de la hora de entrada es a horario; dentro de la tolerancia, en tolerancia; después ya es tarde.
function turnoParaHora(hhmm) {
    const ahora = aMinutos(hhmm);
    if (isNaN(ahora)) return null;

    const { turnos, anticipoMin, toleranciaMin, jornadaHs } = configHorario;
    const ordenados = turnos
        .map(turno => ({ ...turno, inicioVentana: modulo(aMinutos(turno.entrada) - anticipoMin, 1440) }))
        .sort((a, b) => a.inicioVentana - b.inicioVentana);
    const turno = ordenados.filter(t => t.inicioVentana <= ahora).pop() || ordenados[ordenados.length - 1];
    const demora = modulo(ahora - turno.inicioVentana, 1440) - anticipoMin;

    return {
        ...turno,
        salida: desdeMinutos(aMinutos(turno.entrada) + jornadaHs * 60),
        estado: demora <= 0 ? 'presente' : demora <= toleranciaMin ? 'tolerancia' : 'tarde',
        minutosTarde: demora > toleranciaMin ? demora : 0,
        minutosTolerancia: demora > 0 && demora <= toleranciaMin ? demora : 0,
        minutosAntes: Math.max(0, -demora),
        // Pasada la medianoche, el turno noche sigue perteneciendo a la jornada del día anterior.
        esDelDiaAnterior: ahora < turno.inicioVentana
    };
}

// Turno de un registro que ya tiene su turno elegido (puede no ser el de la ventana horaria: quien entra a las
// 12:00 para el turno Tarde viene 2 h antes, no 6 h tarde a la Mañana). Sin turno elegido, el de la hora.
function turnoDeEntrada(hhmm, nombreTurno = '') {
    const porHora = turnoParaHora(hhmm);
    if (!porHora || !nombreTurno || porHora.nombre === nombreTurno) return porHora;
    const elegido = configHorario.turnos.find(t => t.nombre === nombreTurno);
    if (!elegido) return porHora;
    const { jornadaHs, toleranciaMin } = configHorario;
    const base = { ...elegido, salida: desdeMinutos(aMinutos(elegido.entrada) + jornadaHs * 60), minutosTarde: 0, minutosTolerancia: 0, minutosAntes: 0 };
    const antes = modulo(aMinutos(elegido.entrada) - aMinutos(hhmm), 1440);
    if (antes <= jornadaHs * 60) return { ...base, estado: 'presente', minutosAntes: antes, esDelDiaAnterior: false };
    const demora = 1440 - antes;
    if (demora >= jornadaHs * 60) return porHora;
    return {
        ...base,
        estado: demora <= toleranciaMin ? 'tolerancia' : 'tarde',
        minutosTarde: demora > toleranciaMin ? demora : 0,
        minutosTolerancia: demora <= toleranciaMin ? demora : 0,
        esDelDiaAnterior: aMinutos(hhmm) < aMinutos(elegido.entrada)
    };
}

// Hasta cuánto antes de su turno puede entrar alguien a hacer horas extra.
const ANTICIPO_EXTRAS_MAX_MIN = 4 * 60;

// A qué turno viene quien entra a esta hora. Si llega a tiempo a un turno, es ese. Si estaría llegando tarde,
// puede que en realidad venga antes al siguiente: se mira su turno habitual y cuál le queda más cerca.
function elegirTurnoDeEntrada(hhmm, fecha, habitual = '') {
    const porHora = turnoParaHora(hhmm);
    if (!porHora || porHora.estado !== 'tarde') return porHora;
    if (porHora.nombre === habitual && porHora.minutosTarde <= ANTICIPO_EXTRAS_MAX_MIN) return porHora;
    const candidatos = configHorario.turnos
        .filter(t => t.nombre !== porHora.nombre)
        .map(t => ({ t, antes: modulo(aMinutos(t.entrada) - aMinutos(hhmm), 1440) }))
        // Un turno que ese sábado no se trabaja no cuenta.
        .filter(c => c.antes <= ANTICIPO_EXTRAS_MAX_MIN && reglaDelDia(fecha, c.t).tipo !== 'sabado_libre')
        .sort((a, b) => a.antes - b.antes);
    const elegido = candidatos.find(c => c.t.nombre === habitual) || candidatos.find(c => c.antes < porHora.minutosTarde);
    return elegido ? turnoDeEntrada(hhmm, elegido.t.nombre) : porHora;
}

// Turno en que viene trabajando un operario: el que más hizo en los 6 días anteriores (los turnos pueden rotar
// por semana); si no trabajó esos días, el del último día trabajado o, si no hay, el del primero posterior.
function turnoHabitualDe(operarioId, fecha) {
    const dias = state.asistenciaData
        .filter(a => a.operarioId === operarioId && a.fecha !== fecha && a.entrada && esPresencia(a.estado) && !a.turnoAdicional)
        .sort((a, b) => a.fecha.localeCompare(b.fecha));
    const previos = dias.filter(a => a.fecha < fecha);
    if (!previos.length) return dias.length ? turnoDeRegistro(dias[0]) : '';
    const desde = sumarDias(fecha, -6);
    const cuenta = new Map();
    previos.filter(a => a.fecha >= desde).forEach(a => {
        const nombre = turnoDeRegistro(a);
        cuenta.set(nombre, (cuenta.get(nombre) || 0) + 1);
    });
    let mejor = turnoDeRegistro(previos[previos.length - 1]);
    cuenta.forEach((n, nombre) => { if (n > (cuenta.get(mejor) || 0)) mejor = nombre; });
    return mejor;
}

// Jornada a la que corresponde una ENTRADA (para las demás marcas se usa jornadaEn).
function jornadaDeEntrada(momento, operarioId = '') {
    const base = jornadaEn(momento);
    const fecha = fechaISO(momento);
    const turno = elegirTurnoDeEntrada(base.hora, fecha, operarioId ? turnoHabitualDe(operarioId, base.fecha) : '');
    return turno.nombre === base.turno.nombre ? base : { hora: base.hora, turno, fecha };
}

// Jornada, turno y hora de un momento dado (por defecto, ahora). El lector usa la hora real de cada marca.
function jornadaEn(momento) {
    const hora = `${String(momento.getHours()).padStart(2, '0')}:${String(momento.getMinutes()).padStart(2, '0')}`;
    const turno = turnoParaHora(hora);
    return { hora, turno, fecha: turno.esDelDiaAnterior ? sumarDias(fechaISO(momento), -1) : fechaISO(momento) };
}

const jornadaActual = () => jornadaEn(ahora());

// ---- Protección contra datos viejos y relojes mal puestos ----
// Una computadora que estuvo suspendida o sin conexión puede tener en pantalla datos de hace horas,
// o la hora corrida. Antes de guardar se lee el registro actual de la base (transacción), y la hora
// que se usa en todo este archivo es la del servidor (ahora() de reloj.js), no la de la computadora.

// Versión de un registro: cambia con cada escritura (todas guardan actualizadoEn o ultimaMarca).
const msDe = v => v?.toMillis ? v.toMillis() : v instanceof Date ? v.getTime() : Number(v) || 0;
const versionDe = reg => reg ? `${msDe(reg.actualizadoEn)}|${Number(reg.ultimaMarca) || 0}` : 'nuevo';

const MENSAJE_REGISTRO_CAMBIO = 'Este registro cambió hace instantes en otra computadora o por una marca del lector. '
    + 'La pantalla ya se actualizó: revisalo y volvé a guardar.';

// Error con un texto para mostrar tal cual al usuario.
function errorParaMostrar(texto) {
    const error = new Error(texto);
    error.paraMostrar = texto;
    return error;
}

// Comprueba en la base que los registros sigan como estaban cuando se armaron los cambios (versionDe)
// o que todavía no existan ('nuevo'). Si alguno cambió, lanza un error para mostrar.
async function verificarSinCambios(versiones) {
    await runTransaction(state.db, async tx => {
        for (const { id, version } of versiones) {
            const snap = await tx.get(doc(getUserCollection('asistencia'), id));
            const actual = snap.exists() ? versionDe(snap.data()) : 'nuevo';
            if (actual !== version) throw errorParaMostrar(MENSAJE_REGISTRO_CAMBIO);
        }
    });
}

// ---- Días laborables: sábados hasta el mediodía; domingos y feriados no se trabaja (y nadie figura como faltante) ----
const feriadosVigentes = () => Array.isArray(configHorario.feriados) ? configHorario.feriados : FERIADOS_NACIONALES;
export const feriadoDe = fecha => feriadosVigentes().find(f => f.fecha === fecha) || null;

/**
 * Qué jornada corresponde a un turno que empieza en esa fecha:
 * - normal: la jornada completa.
 * - sábado: hasta la hora configurada (por defecto 12:00). Un turno que empieza después es un día no laborable.
 * - domingo o feriado: día no laborable. Nadie figura como faltante; si alguien trabaja, sus horas se cuentan normal.
 * Devuelve { tipo, nombre, laborable, jornadaMin, salida }.
 */
function reglaDelDia(fecha, turno) {
    const jornadaCompleta = configHorario.jornadaHs * 60;
    const salidaNormal = turno ? desdeMinutos(aMinutos(turno.entrada) + jornadaCompleta) : '';
    if (!fecha) return { tipo: 'normal', nombre: '', laborable: true, jornadaMin: jornadaCompleta, salida: salidaNormal };
    const feriado = feriadoDe(fecha);
    if (feriado) return { tipo: 'feriado', nombre: feriado.nombre, laborable: false, jornadaMin: jornadaCompleta, salida: salidaNormal };
    const diaSemana = parsearFecha(fecha).getDay();
    if (diaSemana === 0) return { tipo: 'domingo', nombre: 'Domingo', laborable: false, jornadaMin: jornadaCompleta, salida: salidaNormal };
    if (diaSemana === 6 && configHorario.sabadoHasta && turno) {
        const inicio = aMinutos(turno.entrada);
        const fin = aMinutos(configHorario.sabadoHasta);
        if (inicio < fin) {
            const jornadaMin = Math.min(jornadaCompleta, fin - inicio);
            return { tipo: 'sabado', nombre: `Sábado hasta las ${configHorario.sabadoHasta}`, laborable: true, jornadaMin, salida: desdeMinutos(inicio + jornadaMin) };
        }
        return { tipo: 'sabado_libre', nombre: `Sábado (se trabaja hasta las ${configHorario.sabadoHasta})`, laborable: false, jornadaMin: jornadaCompleta, salida: salidaNormal };
    }
    return { tipo: 'normal', nombre: '', laborable: true, jornadaMin: jornadaCompleta, salida: salidaNormal };
}

// La regla del día para un operario en particular. El turno noche del viernes sale el sábado a la mañana:
// el sábado no le toca trabajar, así que no puede figurar como faltante.
function reglaDelOperario(operarioId, fecha) {
    const general = reglaDelDia(fecha);
    if (!general.laborable || parsearFecha(fecha).getDay() !== 6) return general;
    const habitual = turnoHabitualDe(operarioId, fecha);
    const turno = configHorario.turnos.find(t => t.nombre === habitual);
    const esNoche = turno && aMinutos(turno.entrada) + configHorario.jornadaHs * 60 > 1440;
    return esNoche ? reglaDelDia(fecha, turno) : general;
}

// Hora de salida del turno de esa entrada en esa fecha (el sábado, la del mediodía).
const salidaTurnoDe = (entrada, fecha, nombreTurno = '') => reglaDelDia(fecha, turnoDeEntrada(entrada, nombreTurno)).salida;

// Horas normales y extras propuestas. Las extras salen de los bloques completos trabajados después del turno
// y también de los trabajados antes (entrar 12:00 al turno de las 14:00 son 2 h). Llegar unos minutos antes no suma.
// Si se fue antes de terminar el turno, lo trabajado de más al principio primero completa la jornada.
function calcularHoras(entrada, salida, fecha = '', nombreTurno = '') {
    const turno = turnoDeEntrada(entrada, nombreTurno);
    const fin = aMinutos(salida);
    if (!turno || isNaN(fin)) return { normales: 0, extras: 0, previos: 0 };
    const desdeEntrada = modulo(fin - aMinutos(entrada), 1440);
    const seFueAntesDelTurno = turno.minutosAntes > 0 && desdeEntrada <= turno.minutosAntes;
    const trabajados = seFueAntesDelTurno ? 0 : modulo(fin - (aMinutos(turno.entrada) + turno.minutosTarde), 1440);
    const { jornadaMin } = reglaDelDia(fecha, turno);
    const { extrasFraccionMin } = configHorario;
    const enBloques = minutos => Math.floor(Math.max(0, minutos) / extrasFraccionMin) * extrasFraccionMin;
    const antes = seFueAntesDelTurno ? desdeEntrada : turno.minutosAntes;
    const previos = antes >= extrasFraccionMin ? antes : 0;
    const completa = Math.min(previos, Math.max(0, jornadaMin - trabajados));
    return {
        normales: Number(((Math.min(trabajados, jornadaMin) + completa) / 60).toFixed(2)),
        extras: (enBloques(trabajados - jornadaMin) + enBloques(previos - completa)) / 60,
        previos
    };
}

const turnoDeRegistro = reg => reg.turno || (reg.entrada ? turnoParaHora(reg.entrada)?.nombre : '') || '';

// ---- Salidas durante la jornada ----
// Cada día guarda sus salidas como { salida, reingreso, motivo, nota }. Sin reingreso, la jornada termina en esa salida;
// con reingreso, se descuenta el tiempo que estuvo afuera.
const salidasDe = reg => Array.isArray(reg?.salidas) ? reg.salidas : [];
const salidaEnCurso = salidas => salidas.length > 0 && !salidas[salidas.length - 1].reingreso;
const minutosDesdeEntrada = (entrada, hora) => modulo(aMinutos(hora) - aMinutos(entrada), 1440);
const LIMITE_JORNADA_MIN = 18 * 60;

function ordenarSalidas(entrada, salidas) {
    return [...salidas].sort((a, b) => minutosDesdeEntrada(entrada, a.salida) - minutosDesdeEntrada(entrada, b.salida));
}

// Devuelve qué está mal en una lista ya ordenada, o '' si se puede guardar.
function validarSalidas(entrada, salidas) {
    const rel = hora => minutosDesdeEntrada(entrada, hora);
    let finAnterior = 0;
    for (const [i, s] of salidas.entries()) {
        if (!s.salida) return 'Cada salida necesita la hora en que se fue.';
        if (!s.motivo) return `Elegí el motivo de la salida de las ${s.salida}.`;
        if (rel(s.salida) === 0 || rel(s.salida) > LIMITE_JORNADA_MIN) return `La salida de las ${s.salida} tiene que ser después de la entrada (${entrada}).`;
        if (rel(s.salida) <= finAnterior) return `La salida de las ${s.salida} se superpone con la salida anterior.`;
        if (!s.reingreso) {
            if (i < salidas.length - 1) return `Falta la hora en que volvió de la salida de las ${s.salida}.`;
            continue;
        }
        if (rel(s.reingreso) <= rel(s.salida) || rel(s.reingreso) > LIMITE_JORNADA_MIN) return `El reingreso de las ${s.reingreso} tiene que ser después de la salida (${s.salida}).`;
        finAnterior = rel(s.reingreso);
    }
    return '';
}

const minutosFueraDe = (entrada, salidas) => salidas
    .filter(s => s.salida && s.reingreso)
    .reduce((total, s) => total + minutosDesdeEntrada(entrada, s.reingreso) - minutosDesdeEntrada(entrada, s.salida), 0);

// Hora en que termina el turno si nadie marca la salida: la que se cargó o, si no, la del turno.
function salidaProgramadaDe(reg) {
    if (reg.salidaProgramada) return reg.salidaProgramada;
    if (!reg.salidaMarcada && !salidaEnCurso(salidasDe(reg)) && reg.salida) return reg.salida;
    return salidaTurnoDe(reg.entrada, reg.fecha, reg.turno) || '';
}

// ---- Descansos ----
const descansosDe = reg => Array.isArray(reg?.descansos) ? reg.descansos : [];
const descansoEnCurso = descansos => descansos.length > 0 && !descansos[descansos.length - 1].fin;
const minutosDescansoDe = (entrada, descansos) => descansos
    .filter(d => d.inicio && d.fin)
    .reduce((total, d) => total + minutosDesdeEntrada(entrada, d.fin) - minutosDesdeEntrada(entrada, d.inicio), 0);

/**
 * Recalcula salida, horas normales y extras de un día con todo lo que se marcó.
 * - Salida marcada: termina ahí y las extras salen de los bloques completos pasados del turno.
 * - Sin salida marcada: se toma el turno completo (8 h menos la tardanza).
 * - Se fue sin volver (novedad): termina en esa salida.
 * - Salidas con reingreso y, si así se configuró, el descanso: se descuentan.
 */
function recalcularJornada(datos) {
    const resultado = recalcularJornadaNormal(datos);
    if (!datos.adicional) return resultado;
    // Turno adicional: todas sus horas son extras (a aprobar); las normales ya las cumplió en su jornada.
    const extrasMarcadas = resultado.salidaMarcada && !salidaEnCurso(resultado.salidas) ? resultado.horasExtras : 0;
    return {
        ...resultado,
        horasTrabajadas: 0,
        horasExtras: Number((resultado.horasTrabajadas + extrasMarcadas).toFixed(2))
    };
}

function recalcularJornadaNormal({ entrada, fecha = '', turno = '', salidaProgramada, salidas = [], descansos = [], salidaMarcada = '', horasExtras = 0 }) {
    const ordenadas = ordenarSalidas(entrada, salidas);
    const minutosFuera = minutosFueraDe(entrada, ordenadas);
    const minutosDescanso = minutosDescansoDe(entrada, descansos);
    const seFue = salidaEnCurso(ordenadas);
    const salida = seFue ? ordenadas[ordenadas.length - 1].salida : (salidaMarcada || salidaProgramada);
    const { normales, extras, previos } = calcularHoras(entrada, salida, fecha, turno);
    const descuento = minutosFuera + (configHorario.descuentaDescanso ? minutosDescanso : 0);
    return {
        salidas: ordenadas,
        descansos,
        salida,
        salidaMarcada,
        salidaProgramada,
        minutosFuera,
        minutosDescanso,
        horasTrabajadas: Number(Math.max(0, normales - descuento / 60).toFixed(2)),
        horasExtras: (seFue ? previos > 0 : salidaMarcada) ? extras : parseCantidad(horasExtras)
    };
}

function datosJornada(reg, cambios = {}) {
    return recalcularJornada({
        entrada: reg.entrada,
        fecha: reg.fecha,
        turno: reg.turno || '',
        salidaProgramada: salidaProgramadaDe(reg),
        salidas: salidasDe(reg),
        descansos: descansosDe(reg),
        salidaMarcada: reg.salidaMarcada || '',
        horasExtras: reg.horasExtras,
        adicional: esTurnoAdicional(reg),
        ...cambios
    });
}

// ---- Aprobación de horas extras ----
// Las extras que salen de las marcas no suman hasta que alguien las aprueba: quedarse de más puede ser
// por otra cosa (por ejemplo, una reunión el día de cobro). La aprobación guarda cuántas horas se aprobaron:
// si después cambian (se corrige la salida), vuelven a quedar pendientes.
// Los días anteriores a esta fecha ya se liquidaron así: cuentan como aprobados.
const INICIO_APROBACION_EXTRAS = '2026-12-01';

// '' (sin extras), 'pendiente', 'aprobada' o 'rechazada'.
function estadoExtras(reg) {
    const horas = parseCantidad(reg?.horasExtras);
    if (!(horas > 0)) return '';
    if (reg.fecha && reg.fecha < INICIO_APROBACION_EXTRAS) return 'aprobada';
    const revision = reg.extrasRevision;
    if (revision && Math.abs(parseCantidad(revision.horas) - horas) < 0.01) return revision.estado === 'rechazada' ? 'rechazada' : 'aprobada';
    return 'pendiente';
}

const extrasQueCuentan = reg => estadoExtras(reg) === 'aprobada' ? parseCantidad(reg.horasExtras) : 0;
const puedeAprobarExtras = () => window.pestanaHorarioPermitida?.('reportes') !== false;

// Texto corto de las extras de un día para avisos, Excel e impresión.
function textoExtras(reg) {
    const estado = estadoExtras(reg);
    if (!estado) return '';
    const horas = horasExtraTexto(reg.horasExtras);
    return estado === 'aprobada' ? horas : estado === 'rechazada' ? `${horas} no aprobadas` : `${horas} a aprobar`;
}

window.horariosRevisarExtras = async function(asistenciaId, estado) {
    const reg = state.asistenciaData.find(a => a.id === asistenciaId);
    if (!reg || !puedeAprobarExtras()) return;
    const extrasRevision = estado
        ? { estado, horas: parseCantidad(reg.horasExtras), por: state.usuario?.nombre || state.usuario?.usuario || '', en: ahora() }
        : null;
    try {
        await updateDoc(doc(getUserCollection('asistencia'), asistenciaId), { extrasRevision, actualizadoEn: ahora() });
        if (estado) showNotification(estado === 'aprobada'
            ? `Horas extras de <strong>${escapeHtml(reg.operarioNombre)}</strong> aprobadas: suman ${horasExtraTexto(reg.horasExtras)}.`
            : `Horas extras de <strong>${escapeHtml(reg.operarioNombre)}</strong> no aprobadas: no se cuentan.`, 'success');
    } catch (e) {
        console.error('No se pudo guardar la revisión de las horas extras', e);
        showAlert('No se pudo guardar. Probá de nuevo.', 'danger');
    }
};

// Celda "Extras" del detalle por día: pendientes con Aprobar / No aprobar; las revisadas, con opción de cambiar.
function htmlCeldaExtras(r) {
    const estado = estadoExtras(r);
    if (!estado) return '—';
    const horas = `+${horasExtraTexto(r.horasExtras)}`;
    const gestiona = puedeAprobarExtras() && r.fecha >= INICIO_APROBACION_EXTRAS;
    const por = r.extrasRevision?.por ? ` por ${r.extrasRevision.por}` : '';
    if (estado === 'aprobada') {
        return `<span class="badge badge-extra-horas" title="Aprobadas${escapeHtml(por)}: suman">${horas}</span>`
            + (gestiona ? `<button type="button" class="hor-extras-cambiar" title="Aprobadas${escapeHtml(por)}. Tocá para quitar la aprobación" onclick="horariosRevisarExtras('${r.id}', null)">Aprobadas · deshacer</button>` : '');
    }
    if (estado === 'rechazada') {
        return `<span class="badge hor-extras-rechazada" title="No aprobadas${escapeHtml(por)}: no suman">${horas}</span>`
            + (gestiona ? `<button type="button" class="hor-extras-cambiar" title="No aprobadas${escapeHtml(por)}. Tocá para volver a revisar" onclick="horariosRevisarExtras('${r.id}', null)">No aprobadas · deshacer</button>` : '');
    }
    return `<span class="badge hor-extras-pendiente" title="Pendientes de aprobación: todavía no suman">${horas}</span>`
        + (gestiona
            ? `<div class="hor-extras-acciones">
                <button type="button" class="hor-extras-aprobar" title="Aprobar: las horas suman" onclick="horariosRevisarExtras('${r.id}', 'aprobada')"><i class="bi bi-check-lg"></i>Aprobar</button>
                <button type="button" class="hor-extras-rechazar" title="No aprobar: no se cuentan" onclick="horariosRevisarExtras('${r.id}', 'rechazada')"><i class="bi bi-x-lg"></i>No</button>
              </div>`
            : '<small class="d-block text-muted">A aprobar</small>');
}

// Qué hace la próxima marca de un operario: así funcionará con un lector de huella o tarjeta.
// entrada → (pasadas N horas) descanso → fin del descanso → salida. Antes de N horas, la marca es la salida.
function proximaMarca(reg, hora) {
    if (!reg) return 'entrada';
    if (!esPresencia(reg.estado) || !reg.entrada) return null;
    if (reg.salidaMarcada || salidaEnCurso(salidasDe(reg))) return null;
    const descansos = descansosDe(reg);
    const situacion = situacionDescanso(reg, hora);
    if (situacion === 'abierto') return 'fin_descanso';
    // Descanso vencido (se cerró o se cierra solo): la marca que sigue ya es la salida.
    if (descansoEnCurso(descansos) || situacion === 'vencido') return 'salida';
    const transcurrido = minutosDesdeEntrada(reg.entrada, hora);
    // En los últimos minutos del turno (o después) la marca ya es la salida, no un descanso.
    const finTurno = salidaProgramadaDe(reg);
    const cierreTurno = finTurno ? minutosDesdeEntrada(reg.entrada, finTurno) - SIN_DESCANSO_ANTES_DE_SALIDA_MIN : LIMITE_JORNADA_MIN;
    if (!descansos.length
        && transcurrido >= configHorario.descansoDesdeHs * 60
        && transcurrido <= cierreTurno
        && transcurrido <= LIMITE_JORNADA_MIN) return 'descanso';
    return 'salida';
}
// Desde estos minutos antes de la hora de salida del turno, marcar ya no inicia un descanso sino la salida.
const SIN_DESCANSO_ANTES_DE_SALIDA_MIN = 30;

// ---- Descanso máximo: si no se marca la vuelta, el descanso se cierra solo ----
// Pasados los minutos configurados (por defecto 50) el descanso se cierra automáticamente en ese límite,
// así la marca siguiente ya es la salida del turno.
const descansoMaximoMin = () => parseCantidad(configHorario.descansoMaxMin);

/**
 * Cómo está el último descanso a esta hora:
 * 'abierto'  en curso y dentro del máximo: la marca es la vuelta del descanso
 * 'vencido'  sin cerrar y pasado el máximo: se cierra solo y la marca es la salida
 * null       no hay descanso pendiente
 */
function situacionDescanso(reg, hora) {
    const descansos = descansosDe(reg);
    const ultimo = descansos[descansos.length - 1];
    if (!ultimo?.inicio || ultimo.fin) return null;
    const maximo = descansoMaximoMin();
    const transcurrido = modulo(aMinutos(hora) - aMinutos(ultimo.inicio), 1440);
    return !maximo || transcurrido <= maximo ? 'abierto' : 'vencido';
}

// El descanso cerrado solo queda en el límite y marcado como automático.
function cerrarDescansoAutomatico(descanso) {
    return { ...descanso, fin: desdeMinutos(aMinutos(descanso.inicio) + descansoMaximoMin()), automatico: true };
}

// Texto de un descanso para pantalla, Excel e impresión.
function textoDescanso(d) {
    if (!d.fin) return `Descanso desde ${d.inicio}, sin cerrar`;
    const extra = d.automatico ? ' (cerrado automáticamente)' : d.excedidoMin ? ` (se pasó ${d.excedidoMin} min)` : '';
    return `Descanso ${d.inicio} a ${d.fin}${extra}`;
}

/**
 * Cierra solos los descansos de la jornada que pasaron el máximo sin que se marque la vuelta.
 * Corre cada minuto en cualquier sesión abierta; si nadie tiene la web abierta, se cierra en la próxima marca.
 */
async function cerrarDescansosVencidos() {
    const maximo = descansoMaximoMin();
    // Solo con la hora comprobada contra el servidor (y no recién despertada de una suspensión).
    if (!maximo || !asistenciaCargada || !configCargada || !relojConfirmado()) return;
    const { hora, fecha } = jornadaActual();
    const fechas = new Set([fecha, sumarDias(fecha, -1)]);
    const vencidos = state.asistenciaData.filter(reg => fechas.has(reg.fecha) && !reg.salidaMarcada
        && descansoEnCurso(descansosDe(reg))
        && modulo(aMinutos(hora) - aMinutos(descansosDe(reg).at(-1).inicio), 1440) > maximo);
    for (const { id, operarioNombre } of vencidos) {
        try {
            // Se vuelve a leer el registro en la base: la lista de esta computadora puede estar vieja
            // (por ejemplo, si estuvo suspendida horas) y pisaría la vuelta y la salida que ya marcó el lector.
            await runTransaction(state.db, async tx => {
                const ref = doc(getUserCollection('asistencia'), id);
                const snap = await tx.get(ref);
                if (!snap.exists()) return;
                const reg = { id, ...snap.data() };
                const descansos = descansosDe(reg).slice();
                if (reg.salidaMarcada || !descansoEnCurso(descansos)) return;
                if (modulo(aMinutos(jornadaActual().hora) - aMinutos(descansos.at(-1).inicio), 1440) <= maximo) return;
                descansos[descansos.length - 1] = cerrarDescansoAutomatico(descansos[descansos.length - 1]);
                tx.update(ref, { ...datosJornada(reg, { descansos }), actualizadoEn: ahora() });
            });
        } catch (e) {
            console.error('No se pudo cerrar solo el descanso de', operarioNombre, e);
        }
    }
}

const ACCIONES_MARCA = {
    descanso: { label: 'Descanso', icon: 'bi-cup-hot', css: 'btn-outline-info' },
    fin_descanso: { label: 'Volvió del descanso', icon: 'bi-arrow-return-left', css: 'btn-info' },
    salida: { label: 'Marcar salida', icon: 'bi-door-open', css: 'btn-outline-light' }
};

function textoSalida(s, enCurso = false) {
    const detalle = [MOTIVOS_SALIDA[s.motivo] || s.motivo, s.nota].filter(Boolean).join(' · ');
    const base = s.reingreso
        ? `Salió ${s.salida}, volvió ${s.reingreso}`
        : enCurso ? `Afuera desde las ${s.salida}` : `Se retiró ${s.salida}`;
    return detalle ? `${base} · ${detalle}` : base;
}

// enCurso: la jornada sigue abierta, así que una salida sin reingreso todavía puede volver.
function htmlSalidas(salidas, enCurso = false) {
    if (!salidas.length) return '';
    return `<div class="hor-salidas">${salidas.map((s, i) => `
        <span class="hor-salida${s.reingreso ? '' : ' hor-salida-abierta'}">
            <i class="bi ${s.reingreso ? 'bi-arrow-left-right' : 'bi-box-arrow-right'}"></i>${escapeHtml(textoSalida(s, enCurso && i === salidas.length - 1))}
        </span>`).join('')}</div>`;
}

// ---- Helpers generales ----
function escapeHtml(str) {
    if (str === null || str === undefined || str === '') return '';
    return String(str).replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
}

function iniciales(nombre) {
    const partes = String(nombre || '?').trim().split(/\s+/);
    return ((partes[0]?.[0] || '') + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
}

const textoBusqueda = valor => String(valor || '').toLowerCase();

function ordenarPorNombre(lista) {
    return [...lista].sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'));
}

// Una llegada dentro de la tolerancia nunca es tarde, aunque se haya registrado antes de ampliarla.
function conToleranciaVigente(reg) {
    const { toleranciaMin, jornadaHs } = configHorario;
    const minutos = parseCantidad(reg.minutosTarde);
    if (reg.estado !== 'tarde' || minutos <= 0 || minutos > toleranciaMin) return reg;
    return {
        ...reg,
        estado: 'tolerancia',
        minutosTarde: 0,
        minutosTolerancia: minutos,
        horasTrabajadas: Number(Math.min(jornadaHs, parseCantidad(reg.horasTrabajadas) + minutos / 60).toFixed(2))
    };
}

function aplicarToleranciaVigente() {
    state.asistenciaData = asistenciaGuardada.map(conToleranciaVigente);
}

// ---- Inicialización y Listeners Firestore ----
export function setupHorariosListeners() {
    onSnapshot(getUserCollection('personal'), snapshot => {
        state.operariosData = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        personalCargado = true;
        procesarMarcasLector();
        programarFaltasAutomaticas();
        if (state.currentActivePanel === 'horarios') renderizarHorariosPanel();
        if (state.currentActivePanel === 'dashboard') panelHandlers['dashboardPersonal']?.();
        if (state.currentActivePanel === 'produccion') panelHandlers['produccion']?.();
    }, error => {
        console.error('Error fetching personal:', error);
        showAlert('No se pudo cargar el personal. Recargá la página.', 'danger');
    });

    onSnapshot(getUserCollection('asistencia'), snapshot => {
        asistenciaGuardada = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        aplicarToleranciaVigente();
        asistenciaCargada = true;
        state.asistenciaCargada = true;   // el panel Producción espera esto para calcular los objetivos
        procesarMarcasLector();
        programarFaltasAutomaticas();
        refrescarAdjuntosAbiertos();
        if (state.currentActivePanel === 'horarios') renderizarHorariosPanel();
        if (state.currentActivePanel === 'dashboard') panelHandlers['dashboardPersonal']?.();
        if (state.currentActivePanel === 'produccion') panelHandlers['produccion']?.();
    }, error => {
        console.error('Error fetching asistencia:', error);
        marcarBloqueListo('personal');
        showAlert('No se pudo cargar la asistencia. Recargá la página.', 'danger');
    });

    onSnapshot(getUserCollection('configuracion'), snapshot => {
        const guardada = snapshot.docs.find(d => d.id === 'controlHorario')?.data();
        configHorario = { ...CONFIG_HORARIO_POR_DEFECTO, ...guardada };
        configCargada = true;
        aplicarToleranciaVigente();
        procesarMarcasLector();
        programarFaltasAutomaticas();
        renderizarConfigHorario();
        if (state.currentActivePanel === 'horarios') renderizarHorariosPanel();
        if (state.currentActivePanel === 'dashboard') panelHandlers['dashboardPersonal']?.();
    }, error => {
        console.error('Error fetching configuracion:', error);
        configCargada = true;
        showAlert('No se pudo cargar la configuración de Control Horario. Se usan los valores por defecto.', 'danger');
        if (state.currentActivePanel === 'horarios') renderizarHorariosPanel();
    });

    escucharMarcasLector();
    iniciarControlReloj();
    // Cierra solos los descansos que pasaron el máximo sin marcar la vuelta.
    setInterval(cerrarDescansosVencidos, 60 * 1000);
    // Al pasar la medianoche, el día anterior sin marcas queda como falta.
    setInterval(programarFaltasAutomaticas, 30 * 60 * 1000);
    setInterval(actualizarRelojPlanilla, 1000);
}

export function renderizarHorariosPanel() {
    switchHorariosTab(state.activeHorariosTab || 'diario');
}

export function switchHorariosTab(tabName, render = true) {
    // Un operario solo usa la planilla del día.
    if (typeof window.pestanaHorarioPermitida === 'function' && !window.pestanaHorarioPermitida(tabName)) tabName = 'diario';
    state.activeHorariosTab = tabName;

    ['diario', 'reportes', 'personal'].forEach(nombre => {
        document.getElementById(`tab-btn-horarios-${nombre}`)?.classList.toggle('active', nombre === tabName);
        const vista = document.getElementById(`horarios-vista-${nombre}`);
        if (vista) vista.style.display = nombre === tabName ? 'block' : 'none';
    });

    const visiblesPorTab = {
        'horarios-btn-agregar-operario': ['diario', 'personal'],
        'horarios-btn-marcas': window.pestanaHorarioPermitida?.('reportes') === false ? [] : ['diario', 'reportes'],
        'horarios-btn-certificado': ['reportes'],
        'horarios-btn-exportar-csv': ['reportes'],
        'horarios-btn-imprimir-reporte': ['reportes']
    };
    Object.entries(visiblesPorTab).forEach(([id, tabs]) => {
        const btn = document.getElementById(id);
        if (btn) btn.style.display = tabs.includes(tabName) ? 'inline-flex' : 'none';
    });

    if (!render) return;
    if (tabName === 'diario') renderizarPlanillaDiaria();
    else if (tabName === 'reportes') renderizarReportesOperario();
    else if (tabName === 'personal') renderizarTablaPersonal();
}
window.switchHorariosTab = switchHorariosTab;

// ══════════════════════════════════════════════════════════════════════════════
// VISTA 1: PLANILLA DIARIA (solo quienes todavía no se registraron en la jornada)
// ══════════════════════════════════════════════════════════════════════════════

function escribirTexto(id, valor) {
    const el = document.getElementById(id);
    if (el) el.textContent = valor;
}

function describirLlegada(turno) {
    if (turno.estado === 'tarde') return `tarde (+${formatearMinutos(turno.minutosTarde)})`;
    if (turno.estado === 'tolerancia') return `en tolerancia (+${formatearMinutos(turno.minutosTolerancia)})`;
    if (turno.minutosAntes >= configHorario.extrasFraccionMin) return `a horario, ${formatearMinutos(turno.minutosAntes)} antes (extras a aprobar)`;
    return 'a horario';
}

function pintarRelojPlanilla(jornada) {
    escribirTexto('horarios-reloj', jornada.hora);
    escribirTexto('horarios-fecha-titulo', formatearFechaTexto(jornada.fecha));
    const regla = reglaDelDia(jornada.fecha, jornada.turno);
    escribirTexto('horarios-turno-actual', `Turno ${jornada.turno.nombre}: ${jornada.turno.entrada} a ${regla.salida}`);

    const llegada = document.getElementById('horarios-llegada-estado');
    if (!llegada) return;
    // Domingo, feriado o sábado por la tarde: no hay jornada; si alguien viene, son horas extra.
    if (!regla.laborable) {
        llegada.dataset.estado = 'no_laborable';
        llegada.textContent = regla.tipo === 'feriado'
            ? `Feriado: ${regla.nombre}. No se trabaja: nadie figura como faltante.`
            : `${regla.tipo === 'domingo' ? 'Domingo' : regla.nombre}: no se trabaja. Nadie figura como faltante.`;
        return;
    }
    llegada.dataset.estado = jornada.turno.estado;
    llegada.textContent = `${regla.tipo === 'sabado' ? `Sábado, hasta las ${regla.salida}. ` : ''}Si llega ahora: ${describirLlegada(jornada.turno)}`;
}

function actualizarRelojPlanilla() {
    if (state.currentActivePanel !== 'horarios' || state.activeHorariosTab !== 'diario') return;
    const jornada = jornadaActual();
    pintarRelojPlanilla(jornada);
    if (jornada.fecha !== fechaJornadaMostrada) renderizarPlanillaDiaria();
}

function coincideBusqueda(op) {
    const termino = textoBusqueda(state.elements.buscador?.value);
    if (!termino) return true;
    if (state.currentSearchFilter === 'puestoOperario') return textoBusqueda(op.puesto).includes(termino);
    return textoBusqueda(op.nombre).includes(termino) ||
        textoBusqueda(op.puesto).includes(termino) ||
        textoBusqueda(op.dni).includes(termino);
}

export function renderizarPlanillaDiaria() {
    const jornada = jornadaActual();
    fechaJornadaMostrada = jornada.fecha;
    pintarRelojPlanilla(jornada);

    const lista = document.getElementById('horarios-diario-lista');
    if (!lista) return;

    if (!personalCargado || !asistenciaCargada || !configCargada) {
        lista.innerHTML = '<div class="hor-vacio"><span class="spinner-border spinner-border-sm me-2"></span>Cargando personal…</div>';
        return;
    }

    renderizarEnPlanta(jornada);
    const conRegistro = new Set(state.asistenciaData.filter(a => a.fecha === jornada.fecha).map(r => r.operarioId));
    const activos = state.operariosData.filter(op => op.activo !== false);
    const faltanTodos = activos.filter(op => !conRegistro.has(op.id));
    // El sábado, quien viene del turno noche salió a la mañana: no se lo espera. Si igual viene, aparece al buscarlo por nombre.
    const sinRegistro = faltanTodos.filter(op => reglaDelOperario(op.id, jornada.fecha).tipo !== 'sabado_libre');
    const noVienen = faltanTodos.length - sinRegistro.length;
    const buscando = !!textoBusqueda(state.elements.buscador?.value);
    const visibles = ordenarPorNombre((buscando ? faltanTodos : sinRegistro).filter(coincideBusqueda));

    // Domingo, feriado o sábado por la tarde: nadie está pendiente ni figura como faltante.
    // Las tarjetas quedan guardadas detrás de un botón, por si alguien viene a trabajar igual.
    const regla = reglaDelDia(jornada.fecha, jornada.turno);
    if (!regla.laborable) {
        const vinieron = activos.length - faltanTodos.length;
        const barra = document.getElementById('horarios-progreso-barra');
        if (barra) barra.style.width = '0%';
        escribirTexto('horarios-progreso-texto', `Día no laborable${vinieron ? ` · ${vinieron} vinieron` : ''}`);
        if (!mostrarPendientesNoLaborable) {
            lista.innerHTML = `<div class="hor-vacio"><i class="bi bi-calendar-heart"></i>${regla.tipo === 'feriado' ? `Feriado: ${escapeHtml(regla.nombre)}.` : regla.tipo === 'domingo' ? 'Domingo.' : escapeHtml(regla.nombre) + '.'} No se trabaja y nadie figura como faltante.
                ${sinRegistro.length ? '<button class="btn btn-sm btn-outline-secondary" onclick="horariosMostrarPendientesNoLaborable()"><i class="bi bi-person-check me-1"></i>Registrar a alguien que vino</button>' : ''}</div>`;
            return;
        }
    } else {
        mostrarPendientesNoLaborable = false;
        actualizarProgresoDia(activos.length - noVienen, sinRegistro.length);
        if (noVienen) document.getElementById('horarios-progreso-texto').textContent += ` · ${noVienen} del turno noche no ${noVienen === 1 ? 'trabaja' : 'trabajan'} hoy`;
    }

    if (visibles.length === 0) {
        lista.innerHTML = mensajeListaVacia(activos.length - noVienen, sinRegistro.length);
        return;
    }
    sincronizarTarjetas(lista, visibles);
}

let mostrarPendientesNoLaborable = false;
window.horariosMostrarPendientesNoLaborable = function() {
    mostrarPendientesNoLaborable = true;
    document.getElementById('horarios-diario-lista').innerHTML = '';
    renderizarPlanillaDiaria();
};

// Quienes ya entraron en la jornada: desde acá se anota si se van antes o si vuelven.
let enPlantaTodosLosTurnos = false;

function renderizarEnPlanta(jornada) {
    const seccion = document.getElementById('horarios-en-planta');
    const lista = document.getElementById('horarios-en-planta-lista');
    if (!seccion || !lista) return;

    const delDia = state.asistenciaData.filter(a => a.fecha === jornada.fecha && esPresencia(a.estado) && a.entrada);
    const delTurno = delDia.filter(a => turnoDeRegistro(a) === jornada.turno.nombre);
    const otros = delDia.length - delTurno.length;
    seccion.style.display = delDia.length ? '' : 'none';
    if (!delDia.length) return;

    const mostrados = enPlantaTodosLosTurnos ? delDia : delTurno;
    const visibles = ordenarPorNombre(mostrados
        .map(reg => ({ ...reg, nombre: reg.operarioNombre, puesto: reg.operarioPuesto }))
        .filter(reg => coincideBusqueda({ ...state.operariosData.find(o => o.id === reg.operarioId), ...reg })));
    const situacion = reg => reg.salidaMarcada ? 'retirado'
        : salidaEnCurso(salidasDe(reg)) ? 'afuera'
        : descansoEnCurso(descansosDe(reg)) ? 'descanso' : 'adentro';
    const cuenta = tipo => mostrados.filter(reg => situacion(reg) === tipo).length;
    const resumen = [
        `${cuenta('adentro')} adentro`,
        cuenta('descanso') && `${cuenta('descanso')} en descanso`,
        cuenta('afuera') && `${cuenta('afuera')} afuera`,
        cuenta('retirado') && `${cuenta('retirado')} ya salieron`
    ].filter(Boolean).join(' · ');

    escribirTexto('horarios-en-planta-titulo', enPlantaTodosLosTurnos ? 'Ingresaron hoy' : `En planta · Turno ${jornada.turno.nombre}`);
    escribirTexto('horarios-en-planta-resumen', resumen);
    const alternar = document.getElementById('horarios-en-planta-alternar');
    alternar.style.display = otros ? '' : 'none';
    alternar.textContent = enPlantaTodosLosTurnos ? `Solo turno ${jornada.turno.nombre}` : `Ver también otros turnos (${otros})`;

    if (!visibles.length) {
        lista.innerHTML = `<div class="hor-vacio">${mostrados.length ? 'Nadie coincide con la búsqueda.' : `Todavía no entró nadie del turno ${escapeHtml(jornada.turno.nombre)}.`}</div>`;
        return;
    }

    // Los que ya se fueron quedan al final.
    const ordenSituacion = { descanso: 0, adentro: 0, afuera: 1, retirado: 2 };
    visibles.sort((a, b) => ordenSituacion[situacion(a)] - ordenSituacion[situacion(b)]);

    lista.innerHTML = visibles.map(reg => {
        const salidas = salidasDe(reg);
        const descansos = descansosDe(reg);
        const estadoActual = situacion(reg);
        const info = ESTADOS[reg.estado] || ESTADOS.sin_registrar;
        const turno = turnoDeRegistro(reg);
        const otroTurno = turno && turno !== jornada.turno.nombre ? ` · Turno ${escapeHtml(turno)}` : '';
        const marca = ACCIONES_MARCA[proximaMarca(reg, jornada.hora)];

        let botones = '';
        if (estadoActual === 'afuera') {
            botones = `<button type="button" class="btn btn-sm btn-primary hor-btn-novedad" onclick="horariosAbrirSalida('${reg.id}')"><i class="bi bi-box-arrow-in-right me-1"></i>Volvió</button>`;
        } else if (estadoActual === 'retirado') {
            // Ya se fue: si vuelve a entrar (cubre otro turno), se le abre un turno adicional.
            const tieneAdicional = esTurnoAdicional(reg) || state.asistenciaData.some(a => a.id === idAsistencia(reg.fecha, reg.operarioId, true));
            botones = `${tieneAdicional ? '' : `<button type="button" class="btn btn-sm btn-outline-primary hor-btn-novedad" title="Vuelve a entrar para cubrir otro turno: sus horas quedan como extras a aprobar" onclick="horariosRegistrarTurnoAdicional('${reg.operarioId}')"><i class="bi bi-arrow-repeat me-1"></i>Otro turno</button>`}
                <button type="button" class="btn btn-sm btn-outline-secondary hor-btn-novedad" title="Corregir el registro" onclick="horariosAbrirModalEditarAsistencia('${reg.id}')"><i class="bi bi-pencil"></i></button>`;
        } else if (marca) {
            botones = `
                <button type="button" class="btn btn-sm ${marca.css} hor-btn-novedad" onclick="horariosMarcar('${reg.id}')"><i class="bi ${marca.icon} me-1"></i>${marca.label}</button>
                ${estadoActual === 'adentro' ? `<button type="button" class="btn btn-sm btn-outline-warning hor-btn-novedad" title="Se va antes, con motivo" onclick="horariosAbrirSalida('${reg.id}')"><i class="bi bi-box-arrow-right"></i></button>` : ''}`;
        }

        const lineas = [];
        descansos.forEach(d => lineas.push(d.fin
            ? `<span class="hor-salida hor-descanso${d.automatico || d.excedidoMin ? ' hor-descanso-excedido' : ''}"><i class="bi bi-cup-hot"></i>${escapeHtml(textoDescanso(d))} · ${formatearMinutos(minutosDesdeEntrada(reg.entrada, d.fin) - minutosDesdeEntrada(reg.entrada, d.inicio))}</span>`
            : `<span class="hor-salida hor-descanso hor-salida-abierta"><i class="bi bi-cup-hot"></i>En descanso desde las ${escapeHtml(d.inicio)}${descansoMaximoMin() ? ` (se cierra solo a las ${desdeMinutos(aMinutos(d.inicio) + descansoMaximoMin())})` : ''}</span>`));
        if (reg.salidaMarcada) {
            const extras = parseCantidad(reg.horasExtras);
            const autorizada = reg.salidaAutorizada ? ` · autorizada por ${escapeHtml(reg.salidaAutorizada.por || '')}` : '';
            lineas.push(`<span class="hor-salida hor-retirado"><i class="bi ${reg.salidaAutorizada ? 'bi-person-check' : 'bi-door-closed'}"></i>Salió ${escapeHtml(reg.salidaMarcada)}${autorizada} · ${horasTexto(reg.horasTrabajadas)}${extras > 0 ? ` + ${escapeHtml(textoExtras(reg))} extra` : ''}</span>`);
        }

        return `
            <article class="hor-en-planta hor-en-planta-${estadoActual}">
                <div class="hor-en-planta-fila">
                    <div class="hor-operario">
                        <span class="hor-avatar">${escapeHtml(iniciales(reg.operarioNombre))}</span>
                        <div class="hor-operario-datos">
                            <strong>${escapeHtml(reg.operarioNombre)}</strong>
                            <small>Entró ${escapeHtml(reg.entrada)} · ${esTurnoAdicional(reg) ? '<span class="hor-texto-extra">Turno adicional</span>' : `<span class="hor-texto-${info.css}">${info.label}</span>`}${otroTurno}</small>
                        </div>
                    </div>
                    <div class="hor-en-planta-botones">${botones}</div>
                </div>
                ${lineas.length ? `<div class="hor-salidas">${lineas.join('')}</div>` : ''}
                ${htmlSalidas(salidas, true)}
            </article>`;
    }).join('');
}

// ---- Marcas: descanso, fin del descanso y salida ----
const operariosMarcando = new Set();
// Dos marcas seguidas dentro de este lapso son el mismo gesto (doble toque en el lector): se ignora la segunda.
const MARCA_REPETIDA_MS = 2 * 60 * 1000;

// Qué cambia en el registro con una marca a esta hora, sin guardarlo. null si la jornada ya está cerrada.
function cambiosDeMarca(reg, hora) {
    const accion = proximaMarca(reg, hora);
    if (!accion || accion === 'entrada') return null;

    let cambios;
    const descansos = descansosDe(reg).slice();
    const ultimo = descansos[descansos.length - 1];
    if (accion === 'descanso') {
        cambios = { descansos: [...descansos, { inicio: hora, fin: '' }] };
    } else if (accion === 'fin_descanso') {
        // Vuelta del descanso (siempre dentro del máximo: pasado el límite la marca ya es la salida).
        descansos[descansos.length - 1] = { ...ultimo, fin: hora };
        cambios = { descansos };
    } else if (ultimo && !ultimo.fin && descansoMaximoMin()) {
        // Salida con el descanso vencido y abierto: se cierra solo en el límite.
        descansos[descansos.length - 1] = cerrarDescansoAutomatico(ultimo);
        cambios = { descansos, salidaMarcada: hora };
    } else {
        cambios = { salidaMarcada: hora };
    }

    const datos = datosJornada(reg, cambios);
    return {
        accion,
        datos,
        guardar: {
            ...datos,
            // Se guarda la clasificación vigente de la llegada para que las horas no se ajusten dos veces.
            estado: reg.estado,
            minutosTarde: parseCantidad(reg.minutosTarde),
            minutosTolerancia: parseCantidad(reg.minutosTolerancia),
            ultimaMarca: ahoraMs(),
            actualizadoEn: ahora()
        }
    };
}

// La marca se arma sobre el registro actual de la base, no sobre lo que muestra la pantalla.
async function aplicarMarca(reg, hora) {
    return runTransaction(state.db, async tx => {
        const ref = doc(getUserCollection('asistencia'), reg.id);
        const snap = await tx.get(ref);
        if (!snap.exists()) throw errorParaMostrar(MENSAJE_REGISTRO_CAMBIO);
        const resultado = cambiosDeMarca(conToleranciaVigente({ id: reg.id, ...snap.data() }), hora);
        if (!resultado) return null;
        tx.update(ref, resultado.guardar);
        return resultado;
    });
}

function mensajeMarca(nombre, accion, hora, datos) {
    if (accion === 'descanso') return `<strong>${escapeHtml(nombre)}</strong> empezó el descanso a las ${hora}.`;
    if (accion === 'fin_descanso') {
        const ultimo = datos.descansos[datos.descansos.length - 1];
        const exceso = ultimo.excedidoMin ? `, se pasó ${ultimo.excedidoMin} min` : '';
        return `<strong>${escapeHtml(nombre)}</strong> volvió del descanso (${formatearMinutos(modulo(aMinutos(ultimo.fin) - aMinutos(ultimo.inicio), 1440))}${exceso}).`;
    }
    const extras = parseCantidad(datos.horasExtras);
    const ultimoDescanso = datos.descansos?.[datos.descansos.length - 1];
    const nota = ultimoDescanso?.automatico ? ` El descanso se cerró automáticamente a las ${ultimoDescanso.fin}.` : '';
    return `<strong>${escapeHtml(nombre)}</strong> salió a las ${hora}: ${horasTexto(datos.horasTrabajadas)}${extras > 0 ? ` + ${horasExtraTexto(extras)} extra (a aprobar)` : ''}.${nota}`;
}

window.horariosMarcar = async function(asistenciaId) {
    const reg = state.asistenciaData.find(a => a.id === asistenciaId);
    if (!reg || operariosMarcando.has(reg.operarioId)) return;
    const { hora } = jornadaActual();
    operariosMarcando.add(reg.operarioId);
    try {
        const resultado = await aplicarMarca(reg, hora);
        if (resultado) showNotification(mensajeMarca(reg.operarioNombre, resultado.accion, hora, resultado.datos), resultado.accion === 'salida' ? 'success' : 'info');
        else showAlert(`${escapeHtml(reg.operarioNombre)} ya tiene la jornada cerrada (la pantalla estaba desactualizada).`, 'warning');
        return resultado?.accion || null;
    } catch (e) {
        console.error('Error registrando la marca:', e);
        showAlert(e.paraMostrar || 'No se pudo registrar. Revisá la conexión y volvé a intentar.', 'danger');
    } finally {
        operariosMarcando.delete(reg.operarioId);
    }
};

/**
 * Una sola marca por operario, como la de un lector de huella o tarjeta: la web decide qué es.
 * Sin registro hoy → entrada. Después: descanso (pasadas las horas configuradas), fin del descanso y salida.
 * Para conectar un lector: llamar horariosFicharPorLegajo(legajo) con el DNI o legajo cargado en Personal.
 */
window.horariosFichar = async function(operarioId) {
    const jornada = jornadaActual();
    const delDia = state.asistenciaData.filter(a => a.operarioId === operarioId && a.fecha === jornada.fecha);
    // Si está en un turno adicional, la marca es de ese turno.
    const reg = delDia.find(a => esTurnoAdicional(a) && jornadaAbierta(a)) || delDia.find(a => !esTurnoAdicional(a));
    if (!reg) {
        window.horariosRegistrarEntrada(operarioId);
        return 'entrada';
    }
    const ultima = Number(reg.ultimaMarca) || 0;
    if (ahoraMs() - ultima < MARCA_REPETIDA_MS) return 'repetida';
    if (!proximaMarca(reg, jornada.hora)) return 'cerrada';
    return window.horariosMarcar(reg.id);
};

// El número del lector y el "DNI / Legajo" de Personal se comparan sin puntos, espacios ni ceros a la izquierda:
// "38.123.456" coincide con "38123456" y "007" con "7".
const normalizarLegajo = valor => {
    const texto = String(valor ?? '').trim().replace(/[\s.\-]/g, '');
    return /^\d+$/.test(texto) ? texto.replace(/^0+(?=\d)/, '') : texto.toUpperCase();
};
function buscarOperarioPorLegajo(legajo) {
    const buscado = normalizarLegajo(legajo);
    if (!buscado) return null;
    return state.operariosData.find(o => o.activo !== false && normalizarLegajo(o.dni) === buscado) || null;
}
window.horariosFicharPorLegajo = function(legajo) {
    const buscado = String(legajo || '').trim();
    const op = buscarOperarioPorLegajo(buscado);
    if (!op) {
        showAlert(`No hay ningún operario activo con el legajo ${escapeHtml(buscado)}.`, 'warning');
        return Promise.resolve('desconocido');
    }
    return window.horariosFichar(op.id);
};

window.horariosAlternarEnPlanta = function() {
    enPlantaTodosLosTurnos = !enPlantaTodosLosTurnos;
    renderizarEnPlanta(jornadaActual());
};

// ---- Modal rápido: se va o volvió ----
let guardandoSalida = false;

window.horariosAbrirSalida = function(asistenciaId) {
    const reg = state.asistenciaData.find(a => a.id === asistenciaId);
    if (!reg) return;
    const salidas = ordenarSalidas(reg.entrada, salidasDe(reg));
    const vuelve = salidaEnCurso(salidas);
    const ultima = salidas[salidas.length - 1];

    document.getElementById('salida-asistencia-id').value = asistenciaId;
    document.getElementById('salida-tipo').value = vuelve ? 'reingreso' : 'salida';
    document.getElementById('salida-hora').value = jornadaActual().hora;
    document.getElementById('salida-nota').value = '';
    document.getElementById('salida-titulo').innerHTML = vuelve
        ? `<i class="bi bi-box-arrow-in-right me-2"></i>Volvió: ${escapeHtml(reg.operarioNombre)}`
        : `<i class="bi bi-box-arrow-right me-2"></i>Se va: ${escapeHtml(reg.operarioNombre)}`;
    document.getElementById('salida-contexto').textContent = vuelve
        ? `Salió a las ${ultima.salida} (${MOTIVOS_SALIDA[ultima.motivo] || ultima.motivo}). Se descuenta el tiempo que estuvo afuera.`
        : `Entró a las ${reg.entrada}. Si no vuelve, su jornada termina a esta hora; si vuelve, anotá el reingreso desde acá mismo.`;
    document.getElementById('salida-motivos-grupo').style.display = vuelve ? 'none' : '';
    document.getElementById('salida-nota-label').textContent = vuelve ? 'Detalle al volver (opcional)' : 'Detalle (opcional)';
    document.getElementById('salida-motivos').innerHTML = Object.entries(MOTIVOS_SALIDA).map(([valor, label]) => `
        <input type="radio" class="btn-check" name="salida-motivo" id="salida-motivo-${valor}" value="${valor}" autocomplete="off">
        <label class="btn btn-sm btn-outline-secondary" for="salida-motivo-${valor}">${label}</label>`).join('');

    const modalEl = document.getElementById('modalSalidaJornada');
    modalEl.addEventListener('shown.bs.modal', () => document.getElementById('salida-hora').focus(), { once: true });
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
};

window.horariosGuardarSalida = async function() {
    if (guardandoSalida) return;
    const reg = state.asistenciaData.find(a => a.id === document.getElementById('salida-asistencia-id').value);
    if (!reg) return;

    const vuelve = document.getElementById('salida-tipo').value === 'reingreso';
    const hora = document.getElementById('salida-hora').value;
    const nota = document.getElementById('salida-nota').value.trim();
    const motivo = document.querySelector('input[name="salida-motivo"]:checked')?.value || '';
    if (!hora) {
        showAlert('Cargá la hora.', 'warning');
        return;
    }
    if (!vuelve && !motivo) {
        showAlert('Elegí el motivo de la salida.', 'warning');
        return;
    }

    // Las salidas se arman sobre el registro actual de la base, no sobre lo que muestra la pantalla.
    const armarSalidas = actual => {
        const anteriores = ordenarSalidas(actual.entrada, salidasDe(actual));
        if (vuelve) {
            const ultima = anteriores[anteriores.length - 1];
            if (!ultima || ultima.reingreso) throw errorParaMostrar(MENSAJE_REGISTRO_CAMBIO);
            const notaFinal = [ultima.nota, nota && `Al volver: ${nota}`].filter(Boolean).join(' · ');
            return [...anteriores.slice(0, -1), { ...ultima, reingreso: hora, nota: notaFinal }];
        }
        return ordenarSalidas(actual.entrada, [...anteriores, { salida: hora, reingreso: '', motivo, nota }]);
    };
    let error;
    try {
        error = validarSalidas(reg.entrada, armarSalidas(reg));
    } catch (e) {
        error = e.paraMostrar || 'No se pudo armar la salida.';
    }
    if (error) {
        showAlert(error, 'warning');
        return;
    }

    let datos;
    guardandoSalida = true;
    try {
        await runTransaction(state.db, async tx => {
            const ref = doc(getUserCollection('asistencia'), reg.id);
            const snap = await tx.get(ref);
            if (!snap.exists()) throw errorParaMostrar(MENSAJE_REGISTRO_CAMBIO);
            const actual = conToleranciaVigente({ id: reg.id, ...snap.data() });
            const salidas = armarSalidas(actual);
            const problema = validarSalidas(actual.entrada, salidas);
            if (problema) throw errorParaMostrar(problema);
            datos = datosJornada(actual, { salidas });
            // Se guarda también la clasificación vigente de la llegada para que las horas no se ajusten dos veces.
            tx.update(ref, {
                ...datos,
                estado: actual.estado,
                minutosTarde: parseCantidad(actual.minutosTarde),
                minutosTolerancia: parseCantidad(actual.minutosTolerancia),
                actualizadoEn: ahora()
            });
        });
        const ultima = datos.salidas[datos.salidas.length - 1];
        const mensaje = vuelve
            ? `volvió a las ${hora}, estuvo afuera ${formatearMinutos(minutosDesdeEntrada(reg.entrada, hora) - minutosDesdeEntrada(reg.entrada, ultima.salida))}.`
            : `se fue a las ${hora} (${MOTIVOS_SALIDA[motivo]}).`;
        showNotification(`<strong>${escapeHtml(reg.operarioNombre)}</strong> ${escapeHtml(mensaje)}`, vuelve ? 'success' : 'info');
        bootstrap.Modal.getInstance(document.getElementById('modalSalidaJornada'))?.hide();
    } catch (e) {
        console.error('Error guardando salida:', e);
        showAlert(e.paraMostrar || 'No se pudo guardar. Revisá la conexión y volvé a intentar.', 'danger');
    } finally {
        guardandoSalida = false;
    }
};

function mensajeListaVacia(totalActivos, totalPendientes) {
    if (totalActivos === 0) {
        return `<div class="hor-vacio"><i class="bi bi-people"></i>Todavía no hay operarios cargados.
            <button class="btn btn-sm btn-primary" onclick="horariosAbrirModalOperario()"><i class="bi bi-person-plus-fill me-1"></i>Agregar primer operario</button></div>`;
    }
    if (totalPendientes === 0) {
        return '<div class="hor-vacio"><i class="bi bi-check2-circle"></i>Ya están registrados todos los operarios de esta jornada.</div>';
    }
    return '<div class="hor-vacio"><i class="bi bi-search"></i>Ningún operario pendiente coincide con la búsqueda.</div>';
}

// Agrega y quita solo las tarjetas necesarias, para no perder lo que se esté escribiendo en otra.
function sincronizarTarjetas(lista, operarios) {
    const ids = new Set(operarios.map(op => op.id));
    [...lista.children].forEach(el => {
        if (!ids.has(el.dataset.operarioId)) el.remove();
    });

    let anterior = null;
    operarios.forEach(op => {
        const firma = JSON.stringify([op.nombre, op.puesto]);
        let tarjeta = lista.querySelector(`[data-operario-id="${op.id}"]`);
        if (tarjeta && tarjeta.dataset.firma !== firma && !tarjeta.contains(document.activeElement)) {
            tarjeta.remove();
            tarjeta = null;
        }
        if (!tarjeta) tarjeta = crearTarjetaOperario(op, firma);

        const lugar = anterior ? anterior.nextElementSibling : lista.firstElementChild;
        if (tarjeta !== lugar) lista.insertBefore(tarjeta, lugar);
        anterior = tarjeta;
    });
}

function crearTarjetaOperario(op, firma) {
    const tarjeta = document.createElement('article');
    tarjeta.className = 'hor-tarjeta';
    tarjeta.dataset.operarioId = op.id;
    tarjeta.dataset.firma = firma;

    const botonAusencia = (estado, label) => `
        <button type="button" class="hor-ausencia hor-ausencia-${ESTADOS[estado].css}" title="${ESTADOS[estado].label}"
            onclick="horariosRegistrarAusencia('${op.id}', '${estado}')">${label}</button>`;

    tarjeta.innerHTML = `
        <div class="hor-operario">
            <span class="hor-avatar">${escapeHtml(iniciales(op.nombre))}</span>
            <div class="hor-operario-datos">
                <strong>${escapeHtml(op.nombre)}</strong>
                ${op.puesto ? `<small>${escapeHtml(op.puesto)}</small>` : ''}
            </div>
        </div>
        <button type="button" class="btn btn-primary hor-btn-entrada" onclick="horariosRegistrarEntrada('${op.id}')">
            <i class="bi bi-box-arrow-in-right me-1"></i>Registrar entrada
        </button>
        <div class="hor-ausencias">
            ${botonAusencia('falta_injustificada', 'Falta injust.')}
            ${botonAusencia('falta_justificada', 'Falta justif.')}
            ${botonAusencia('franco', 'Franco')}
        </div>
        <input type="text" class="form-control form-control-sm" data-campo="obs" aria-label="Motivo u observación de ${escapeHtml(op.nombre)}" placeholder="Motivo u observación (opcional)">`;
    return tarjeta;
}

function actualizarProgresoDia(totalActivos, totalPendientes) {
    const cargados = totalActivos - totalPendientes;
    const barra = document.getElementById('horarios-progreso-barra');
    if (barra) barra.style.width = totalActivos ? `${(cargados / totalActivos) * 100}%` : '0%';
    escribirTexto('horarios-progreso-texto', totalActivos ? `${cargados} de ${totalActivos} registrados` : 'Sin operarios');
}

function fijarTarjetaOcupada(operarioId, ocupada) {
    document.querySelector(`.hor-tarjeta[data-operario-id="${operarioId}"]`)
        ?.querySelectorAll('button').forEach(btn => { btn.disabled = ocupada; });
}

// Guarda el registro de la jornada; al llegar el snapshot el operario sale solo de la lista.
async function registrarEnJornada(operarioId, armarDatos, jornada = jornadaActual()) {
    const op = state.operariosData.find(o => o.id === operarioId);
    if (!op || operariosRegistrando.has(operarioId)) return;

    if (state.asistenciaData.some(a => a.operarioId === operarioId && a.fecha === jornada.fecha)) {
        showAlert(`${escapeHtml(op.nombre)} ya está registrado en esta jornada.`, 'warning');
        renderizarPlanillaDiaria();
        return;
    }

    const tarjeta = document.querySelector(`.hor-tarjeta[data-operario-id="${operarioId}"]`);
    const observaciones = tarjeta?.querySelector('[data-campo="obs"]')?.value.trim() || '';
    const { datos, mensaje, tipo } = armarDatos(jornada);
    const docId = `${jornada.fecha}_${operarioId}`;

    operariosRegistrando.add(operarioId);
    fijarTarjetaOcupada(operarioId, true);
    try {
        // Solo si el día sigue sin registro en la base (el lector u otra computadora pueden haberlo cargado recién).
        await runTransaction(state.db, async tx => {
            const ref = doc(getUserCollection('asistencia'), docId);
            const snap = await tx.get(ref);
            if (snap.exists() && !esFaltaAutomatica(snap.data())) {
                throw errorParaMostrar(`${op.nombre} ya está registrado en esta jornada (la pantalla estaba desactualizada).`);
            }
            tx.set(ref, {
                operarioId,
                operarioNombre: op.nombre,
                operarioPuesto: op.puesto || '',
                fecha: jornada.fecha,
                ...datos,
                observaciones,
                motivo: datos.estado.includes('falta') ? observaciones : '',
                actualizadoEn: ahora()
            });
        });
        showNotification(`<strong>${escapeHtml(op.nombre)}</strong>: ${mensaje}
            <button type="button" class="hor-deshacer" onclick="horariosDeshacerRegistro('${docId}', this)">Deshacer</button>`, tipo, 8000);
    } catch (e) {
        console.error('Error registrando asistencia:', e);
        fijarTarjetaOcupada(operarioId, false);
        showAlert(e.paraMostrar ? escapeHtml(e.paraMostrar) : `No se pudo registrar a ${escapeHtml(op.nombre)}. Revisá la conexión y volvé a intentar.`, 'danger');
    } finally {
        operariosRegistrando.delete(operarioId);
    }
}

// Al entrar se propone el turno completo de ese día; al marcar la salida se recalcula con la hora real.
// En domingos y feriados las horas se cuentan igual que un día normal (el día solo deja de contar como falta).
function datosEntrada({ hora, turno, fecha }) {
    const regla = reglaDelDia(fecha, turno);
    const { normales, extras } = calcularHoras(hora, regla.salida, fecha, turno.nombre);
    return {
        estado: turno.estado,
        turno: turno.nombre,
        entrada: hora,
        salida: regla.salida,
        horasTrabajadas: normales,
        minutosTarde: turno.minutosTarde,
        minutosTolerancia: turno.minutosTolerancia,
        horasExtras: extras,   // solo si entró una o más horas antes de su turno
        ...(regla.tipo !== 'normal' ? { tipoDia: regla.tipo } : {}),
        ultimaMarca: ahoraMs()
    };
}

window.horariosRegistrarEntrada = function(operarioId) {
    registrarEnJornada(operarioId, ({ hora, turno, fecha }) => {
        const descripcion = describirLlegada(turno);
        return {
            datos: datosEntrada({ hora, turno, fecha }),
            mensaje: `entrada ${hora}, turno ${turno.nombre}, ${turno.estado === 'tarde' ? `<strong>${descripcion}</strong>` : descripcion}.`,
            tipo: { presente: 'success', tolerancia: 'info', tarde: 'warning' }[turno.estado]
        };
    }, jornadaDeEntrada(ahora(), operarioId));
};

// Vuelve a entrar el mismo día (cubre otro turno): registro aparte, con todas sus horas como extras a aprobar.
window.horariosRegistrarTurnoAdicional = async function(operarioId) {
    const op = state.operariosData.find(o => o.id === operarioId);
    if (!op || operariosRegistrando.has(operarioId)) return;
    const entradaAhora = jornadaDeEntrada(ahora());
    const jornada = entradaAhora.fecha === jornadaActual().fecha ? entradaAhora : jornadaActual();
    operariosRegistrando.add(operarioId);
    try {
        await runTransaction(state.db, async tx => {
            const refPrincipal = doc(getUserCollection('asistencia'), idAsistencia(jornada.fecha, operarioId));
            const refAdicional = doc(getUserCollection('asistencia'), idAsistencia(jornada.fecha, operarioId, true));
            const principal = await tx.get(refPrincipal);
            const adicional = await tx.get(refAdicional);
            if (adicional.exists()) throw errorParaMostrar(`${op.nombre} ya tiene un turno adicional en esta jornada.`);
            if (principal.exists() && jornadaAbierta(principal.data()) && !esEntradaDeOtroTurno(principal.data(), ahoraMs())) {
                throw errorParaMostrar(`${op.nombre} todavía no marcó la salida de su turno: marcala primero.`);
            }
            tx.set(refAdicional, {
                operarioId,
                operarioNombre: op.nombre,
                operarioPuesto: op.puesto || '',
                fecha: jornada.fecha,
                ...datosEntradaAdicional(jornada),
                entradaTs: ahoraMs(),
                observaciones: '',
                motivo: '',
                actualizadoEn: ahora()
            });
        });
        showNotification(`<strong>${escapeHtml(op.nombre)}</strong>: entrada ${jornada.hora} a un turno adicional (${escapeHtml(jornada.turno.nombre)}). Sus horas quedan como extras a aprobar.`, 'info');
    } catch (e) {
        console.error('Error registrando el turno adicional:', e);
        showAlert(e.paraMostrar ? escapeHtml(e.paraMostrar) : 'No se pudo registrar. Revisá la conexión y volvé a intentar.', 'danger');
    } finally {
        operariosRegistrando.delete(operarioId);
    }
};

window.horariosRegistrarAusencia = function(operarioId, estado) {
    // Falta justificada y franco abren su ventana (varios días, certificado, franco pago).
    if (estado === 'falta_justificada' || estado === 'franco') {
        const obs = document.querySelector(`.hor-tarjeta[data-operario-id="${operarioId}"] [data-campo="obs"]`)?.value.trim() || '';
        if (estado === 'franco') window.horariosAbrirFranco(operarioId, jornadaActual().fecha, { motivo: obs });
        else window.horariosAbrirFaltaJustificada(operarioId, jornadaActual().fecha, obs);
        return;
    }
    registrarEnJornada(operarioId, () => ({
        datos: { estado, turno: '', entrada: '', salida: '', horasTrabajadas: 0, minutosTarde: 0, horasExtras: 0 },
        mensaje: `${ESTADOS[estado].label.toLowerCase()}.`,
        tipo: 'info'
    }));
};

window.horariosDeshacerRegistro = async function(docId, boton) {
    boton.disabled = true;
    try {
        await eliminarAsistenciaConAdjuntos(docId);
        const toast = boton.closest('.toast');
        if (toast) bootstrap.Toast.getOrCreateInstance(toast).hide();
    } catch (e) {
        console.error('Error deshaciendo registro:', e);
        boton.disabled = false;
        showAlert('No se pudo deshacer el registro.', 'danger');
    }
};

// ══════════════════════════════════════════════════════════════════════════════
// LECTOR DE HUELLA / TARJETA (ZKTeco)
// El programa de la carpeta lector-zkteco/ copia cada marca del lector a la colección marcasLector
// con { legajo, fechaHora: 'AAAA-MM-DDTHH:MM:SS', procesada: false }. Cualquier sesión abierta con
// Control Horario la convierte en entrada, descanso o salida, con la hora real en que se marcó.
// ══════════════════════════════════════════════════════════════════════════════

// Pasadas cuántas horas del fin del turno una marca ya no cierra la jornada del día anterior (turno noche).
const MARGEN_CIERRE_JORNADA_ANTERIOR_MIN = 4 * 60;
// Solo se avisa en pantalla de las marcas recientes; las atrasadas se procesan en silencio.
const AVISO_MARCA_RECIENTE_MS = 10 * 60 * 1000;
const TEXTO_RESULTADO_LECTOR = {
    desconocido: 'legajo no cargado en Personal',
    repetida: 'marca repetida',
    cerrada: 'la jornada ya estaba cerrada',
    anterior: 'marca más vieja que la última registrada',
    ausente: 'tiene cargada una ausencia en la jornada',
    fecha_invalida: 'la marca llegó sin fecha válida',
    salida_autorizada: 'tarjeta: autorizó una salida',
    autorizacion_sin_marca: 'tarjeta: nadie había marcado antes',
    autorizacion_sin_salida: 'tarjeta: la marca anterior no se podía tomar como salida'
};

let marcasLectorPendientes = [];
let procesandoMarcasLector = false;
let hayMarcasNuevas = false;

function escucharMarcasLector() {
    onSnapshot(query(getUserCollection('marcasLector'), where('procesada', '==', false)), snapshot => {
        marcasLectorPendientes = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        procesarMarcasLector();
    }, error => {
        // Sin permiso en las reglas de Firestore todavía no se usa el lector: no se molesta al usuario.
        console.warn('Marcas del lector no disponibles:', error.code || error);
    });
}

// "2026-11-25T06:02:41" → fecha local, sin depender de la zona horaria del navegador.
function leerFechaHoraLector(texto) {
    const m = String(texto || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    const [, y, mes, d, h, min, seg] = m.map(Number);
    return new Date(y, mes - 1, d, h, min, seg || 0);
}

function momentoDe(fecha, hhmm) {
    const momento = parsearFecha(fecha);
    const [h, m] = hhmm.split(':').map(Number);
    momento.setHours(h, m, 0, 0);
    return momento;
}

// El turno noche sigue abierto pasada la medianoche: su salida pertenece a la jornada anterior.
function jornadaAnteriorAbierta(reg, ms) {
    if (!jornadaAbierta(reg)) return false;
    const entradaMs = entradaMsDe(reg);
    const finTurno = salidaProgramadaDe(reg);
    const duracionMin = finTurno ? minutosDesdeEntrada(reg.entrada, finTurno) : configHorario.jornadaHs * 60;
    const limiteMs = entradaMs + (duracionMin + MARGEN_CIERRE_JORNADA_ANTERIOR_MIN) * 60000;
    return ms > entradaMs && ms <= limiteMs;
}

// Presente, con entrada y todavía sin salida.
const jornadaAbierta = reg => !!reg && esPresencia(reg.estado) && !!reg.entrada && !reg.salidaMarcada && !salidaEnCurso(salidasDe(reg));

function entradaMsDe(reg) {
    const guardada = Number(reg.entradaTs) || 0;
    if (guardada) return guardada;
    const momento = momentoDe(reg.fecha, reg.entrada);
    if (turnoDeEntrada(reg.entrada, reg.turno)?.esDelDiaAnterior) momento.setDate(momento.getDate() + 1);
    return momento.getTime();
}

// ---- Turno adicional: el mismo operario vuelve a entrar el mismo día (por ejemplo, cubre otro turno) ----
// Va en un registro aparte ("<fecha>_<operario>_2"), marcado turnoAdicional. Sus horas son todas extras
// (pendientes de aprobación) y no cuenta como otro día trabajado.
const SUFIJO_TURNO_ADICIONAL = '_2';
const esTurnoAdicional = reg => !!reg?.turnoAdicional;
const idAsistencia = (fecha, operarioId, adicional = false) => `${fecha}_${operarioId}${adicional ? SUFIJO_TURNO_ADICIONAL : ''}`;
// Después de marcar la salida, una marca recién a partir de este lapso ya es la entrada a otro turno.
const SEPARACION_TURNO_ADICIONAL_MS = 60 * 60 * 1000;

// ¿Una marca a esta hora es la entrada a otro turno, y no parte de la jornada que ya tiene registrada?
function esEntradaDeOtroTurno(reg, ms) {
    if (!reg || !esPresencia(reg.estado) || !reg.entrada || ms <= entradaMsDe(reg)) return false;
    // Ya se fue: pasado un rato, la marca es una nueva entrada.
    if (!jornadaAbierta(reg)) return ms - (Number(reg.ultimaMarca) || 0) >= SEPARACION_TURNO_ADICIONAL_MS;
    // Sin salida marcada y muy lejos del fin de su turno: se tomó el turno completo y esta es otra entrada.
    return !jornadaAnteriorAbierta(reg, ms);
}

function datosEntradaAdicional(jornada) {
    const base = datosEntrada(jornada);
    return {
        ...base,
        estado: 'presente',
        minutosTarde: 0,
        minutosTolerancia: 0,
        horasTrabajadas: 0,
        horasExtras: parseCantidad(base.horasTrabajadas) + parseCantidad(base.horasExtras),
        turnoAdicional: true
    };
}

async function procesarMarcasLector() {
    if (!personalCargado || !asistenciaCargada || !configCargada || !marcasLectorPendientes.length) return;
    if (procesandoMarcasLector) {
        hayMarcasNuevas = true;
        return;
    }
    procesandoMarcasLector = true;
    try {
        do {
            hayMarcasNuevas = false;
            const enOrden = marcasLectorPendientes
                .map(marca => ({ ...marca, momento: leerFechaHoraLector(marca.fechaHora) }))
                .sort((a, b) => (a.momento?.getTime() || 0) - (b.momento?.getTime() || 0));
            for (const marca of enOrden) {
                try {
                    await procesarMarcaLector(marca);
                } catch (e) {
                    console.error('No se pudo procesar la marca del lector', marca.id, e);
                }
            }
        } while (hayMarcasNuevas);
    } finally {
        procesandoMarcasLector = false;
    }
}

async function procesarMarcaLector(marca) {
    const refMarca = doc(getUserCollection('marcasLector'), marca.id);
    const legajo = String(marca.legajo ?? '').trim();
    const op = buscarOperarioPorLegajo(legajo);
    const momento = marca.momento;

    // Legajo todavía no cargado en Personal: la marca queda esperando (se procesa sola cuando se cargue).
    // Pasados unos días se da por perdida, para que no quede pendiente para siempre.
    // Tarjeta de quien autoriza: no es su propia marca, confirma la salida de quien acaba de marcar.
    if (momento && esTarjetaDeAutorizador(marca, legajo)) return procesarAutorizacionSalida(marca, op, refMarca);

    if (!op && momento && ahoraMs() - momento.getTime() < ESPERA_LEGAJO_DESCONOCIDO_MS) {
        avisarLegajoDesconocido(legajo, momento);
        return;
    }

    // Una transacción por marca: si hay varias pestañas abiertas, solo una la procesa.
    const resultado = await runTransaction(state.db, async tx => {
        const actual = await tx.get(refMarca);
        if (!actual.exists() || actual.data().procesada) return null;

        // Deja la marca como procesada, con qué se hizo con ella. aviso: lo que hace falta para el mensaje en pantalla.
        const cerrar = (accion, asistenciaId = '', aviso = {}) => {
            tx.update(refMarca, {
                procesada: true,
                resultado: accion,
                operarioId: op?.id || '',
                operarioNombre: op?.nombre || '',
                asistenciaId,
                procesadaEn: ahora(),
                procesadaPor: state.usuario?.usuario || ''
            });
            return { accion, ...aviso };
        };

        if (!op || !momento) return cerrar(op ? 'fecha_invalida' : 'desconocido');

        const ms = momento.getTime();
        const jornada = jornadaEn(momento);
        const fechaAnterior = sumarDias(jornada.fecha, -1);
        const refDe = (fecha, adicional) => doc(getUserCollection('asistencia'), idAsistencia(fecha, op.id, adicional));
        const refHoy = refDe(jornada.fecha, false);
        const refHoyAdicional = refDe(jornada.fecha, true);
        const leer = async r => { const s = await tx.get(r); return s.exists() ? { id: s.id, ...s.data() } : null; };
        const guardadoHoy = await leer(refHoy);
        const adicionalHoy = await leer(refHoyAdicional);
        const anterior = await leer(refDe(fechaAnterior, false));
        const adicionalAnterior = await leer(refDe(fechaAnterior, true));

        // La falta que el sistema puso sola (día sin marcas) no frena una marca: si la marca llega tarde
        // (por ejemplo, la computadora estuvo apagada), el día se registra normalmente encima.
        const hoy = guardadoHoy && !guardadoHoy.automatica ? guardadoHoy : null;
        let ref = refHoy;
        let reg = null;
        let otroTurno = false;
        if (jornadaAbierta(adicionalHoy)) {
            // Está en un turno adicional: la marca es de ese turno.
            ref = refHoyAdicional;
            reg = adicionalHoy;
        } else if (hoy && !esAusencia(hoy.estado) && esEntradaDeOtroTurno(hoy, ms)) {
            // Ya cumplió su jornada y vuelve a entrar (cubre otro turno).
            if (adicionalHoy) {
                ref = refHoyAdicional;
                reg = adicionalHoy;
            } else {
                otroTurno = true;
            }
        } else if (hoy) {
            reg = hoy;
        } else if (jornadaAnteriorAbierta(adicionalAnterior, ms)) {
            ref = refDe(fechaAnterior, true);
            reg = adicionalAnterior;
        } else if (jornadaAnteriorAbierta(anterior, ms)) {
            ref = refDe(fechaAnterior, false);
            reg = anterior;
        }

        // Es una entrada: se decide a qué turno viene (puede entrar horas antes de su turno a hacer extras).
        let entrada = jornada;
        let refEntrada = refHoy;
        if (otroTurno || !reg) {
            const posible = jornadaDeEntrada(momento, otroTurno ? '' : op.id);
            if (posible.fecha === jornada.fecha) {
                entrada = posible;
            } else {
                // De madrugada, antes del turno de la mañana: es la jornada de hoy, no la de ayer.
                const deHoy = await leer(refDe(posible.fecha, false));
                if (!deHoy || deHoy.automatica) {
                    entrada = posible;
                    refEntrada = refDe(posible.fecha, false);
                    otroTurno = false;
                }
            }
        }

        if (otroTurno) {
            tx.set(refHoyAdicional, {
                operarioId: op.id,
                operarioNombre: op.nombre,
                operarioPuesto: op.puesto || '',
                fecha: jornada.fecha,
                ...datosEntradaAdicional(entrada),
                entradaTs: ms,
                ultimaMarca: ms,
                observaciones: '',
                motivo: '',
                origen: 'lector',
                actualizadoEn: ahora()
            });
            return cerrar('entrada_adicional', refHoyAdicional.id, { hora: entrada.hora, turno: entrada.turno });
        }

        if (!reg || refEntrada !== refHoy) {
            tx.set(refEntrada, {
                operarioId: op.id,
                operarioNombre: op.nombre,
                operarioPuesto: op.puesto || '',
                fecha: entrada.fecha,
                ...datosEntrada(entrada),
                entradaTs: ms,
                ultimaMarca: ms,
                observaciones: '',
                motivo: '',
                origen: 'lector',
                actualizadoEn: ahora()
            });
            return cerrar('entrada', refEntrada.id, { hora: entrada.hora, turno: entrada.turno });
        }

        reg = conToleranciaVigente(reg);
        if (esAusencia(reg.estado)) return cerrar('ausente', reg.id);
        const diferencia = ms - (Number(reg.ultimaMarca) || 0);
        if (Math.abs(diferencia) < MARCA_REPETIDA_MS) return cerrar('repetida', reg.id);
        if (diferencia < 0) return cerrar('anterior', reg.id);

        const cambios = cambiosDeMarca(reg, jornada.hora);
        if (!cambios) return cerrar('cerrada', reg.id);
        tx.update(ref, { ...cambios.guardar, ultimaMarca: ms, origenUltimaMarca: 'lector' });
        return cerrar(cambios.accion, reg.id, { hora: jornada.hora, datos: cambios.datos, ms, asistenciaId: reg.id });
    });

    if (resultado?.ms) {
        marcasRecientes.push({ asistenciaId: resultado.asistenciaId, ms: resultado.ms });
        if (marcasRecientes.length > 50) marcasRecientes.splice(0, marcasRecientes.length - 50);
    }
    if (resultado && op && momento && ahoraMs() - momento.getTime() < AVISO_MARCA_RECIENTE_MS) avisarMarcaLector(op, resultado);
}

// ---- Salida autorizada: huella del operario + tarjeta de quien autoriza, enseguida ----
// Sirve para quien se retira en el horario de descanso: su marca se tomaría como descanso,
// pero si el encargado pasa su tarjeta dentro de unos minutos, queda como salida a la hora de la huella.
const VENTANA_AUTORIZACION_MS = 3 * 60 * 1000;
const VERIFICACION_TARJETA = '4';
// Jornadas marcadas por el lector en esta pestaña hace poco (la lista de asistencia puede tardar en actualizarse).
const marcasRecientes = [];

const autorizadoresSalida = () =>
    (Array.isArray(configHorario.autorizadoresSalida) ? configHorario.autorizadoresSalida : []).map(normalizarLegajo).filter(Boolean);

function esTarjetaDeAutorizador(marca, legajo) {
    return String(marca.verificacion ?? '') === VERIFICACION_TARJETA && autorizadoresSalida().includes(normalizarLegajo(legajo));
}

const horaDe = momento => `${String(momento.getHours()).padStart(2, '0')}:${String(momento.getMinutes()).padStart(2, '0')}`;

// Qué cambia en la jornada para que la última marca (a esta hora) quede como salida. null si no corresponde.
function cambiosSalidaAutorizada(reg, hora) {
    if (!esPresencia(reg.estado) || !reg.entrada || salidaEnCurso(salidasDe(reg))) return null;
    if (reg.salidaMarcada) return reg.salidaMarcada === hora ? {} : null;       // ya era la salida: queda autorizada
    const descansos = descansosDe(reg).slice();
    const ultimo = descansos[descansos.length - 1];
    if (ultimo && !ultimo.fin && ultimo.inicio === hora) {                       // se tomó como descanso: se quita
        descansos.pop();
        return { descansos, salidaMarcada: hora };
    }
    if (ultimo && ultimo.fin === hora) return { salidaMarcada: hora };          // volvía del descanso y se va
    return null;
}

async function procesarAutorizacionSalida(marca, autorizador, refMarca) {
    const ms = marca.momento.getTime();
    const nombreAutorizador = autorizador?.nombre || `legajo ${marca.legajo}`;
    const enVentana = t => t <= ms && ms - t <= VENTANA_AUTORIZACION_MS;
    // Candidatas: lo que esta pestaña acaba de procesar y lo que ya llegó a la lista de asistencia.
    const candidatas = new Set([
        ...marcasRecientes.filter(m => enVentana(m.ms)).map(m => m.asistenciaId),
        ...state.asistenciaData.filter(r => enVentana(Number(r.ultimaMarca) || 0)).map(r => r.id)
    ].filter(Boolean));

    const resultado = await runTransaction(state.db, async tx => {
        const actual = await tx.get(refMarca);
        if (!actual.exists() || actual.data().procesada) return null;

        // La jornada que se marcó más cerca antes de la tarjeta, de otra persona.
        let elegida = null;
        for (const id of candidatas) {
            const snap = await tx.get(doc(getUserCollection('asistencia'), id));
            if (!snap.exists()) continue;
            const reg = { id: snap.id, ...snap.data() };
            const t = Number(reg.ultimaMarca) || 0;
            if (reg.operarioId === autorizador?.id || !enVentana(t)) continue;
            if (!elegida || t > elegida.t) elegida = { reg, t };
        }

        const cerrar = (accion, extra = {}) => {
            tx.update(refMarca, {
                procesada: true,
                resultado: accion,
                operarioId: autorizador?.id || '',
                operarioNombre: autorizador?.nombre || '',
                procesadaEn: ahora(),
                procesadaPor: state.usuario?.usuario || '',
                ...extra
            });
            return { accion, ...extra };
        };

        if (!elegida) return cerrar('autorizacion_sin_marca');
        const reg = conToleranciaVigente(elegida.reg);
        const hora = horaDe(new Date(elegida.t));
        const cambios = cambiosSalidaAutorizada(reg, hora);
        const extra = { asistenciaId: reg.id, autorizaA: reg.operarioNombre || '' };
        if (!cambios) return cerrar('autorizacion_sin_salida', extra);

        const datos = datosJornada(reg, cambios);
        tx.update(doc(getUserCollection('asistencia'), reg.id), {
            ...datos,
            estado: reg.estado,
            minutosTarde: parseCantidad(reg.minutosTarde),
            minutosTolerancia: parseCantidad(reg.minutosTolerancia),
            salidaAutorizada: { por: nombreAutorizador, legajo: String(marca.legajo ?? ''), hora: horaDe(marca.momento) },
            actualizadoEn: ahora()
        });
        return cerrar('salida_autorizada', { ...extra, hora, horas: datos.horasTrabajadas });
    });

    if (!resultado || ahoraMs() - ms >= AVISO_MARCA_RECIENTE_MS || state.currentActivePanel !== 'horarios') return;
    const icono = '<i class="bi bi-person-check me-1"></i>';
    if (resultado.accion === 'salida_autorizada') {
        showNotification(`${icono}<strong>${escapeHtml(resultado.autorizaA)}</strong> salió a las ${resultado.hora} (${horasTexto(resultado.horas)}), autorizado por ${escapeHtml(nombreAutorizador)}.`, 'success');
    } else {
        showNotification(`${icono}La tarjeta de ${escapeHtml(nombreAutorizador)} no autorizó ninguna salida: ${resultado.accion === 'autorizacion_sin_marca'
            ? 'nadie marcó con la huella en los últimos 3 minutos'
            : `la última marca de ${escapeHtml(resultado.autorizaA)} no se puede tomar como salida`}. La tarjeta no registra horario; para tu entrada o salida usá la huella.`, 'warning', 9000);
    }
}

// Avisa una sola vez por legajo (y solo si la marca es reciente) que hay que cargarlo en Personal.
const ESPERA_LEGAJO_DESCONOCIDO_MS = 7 * 24 * 60 * 60 * 1000;
const legajosAvisados = new Set();
function avisarLegajoDesconocido(legajo, momento) {
    if (legajosAvisados.has(legajo) || ahoraMs() - momento.getTime() > AVISO_MARCA_RECIENTE_MS) return;
    if (state.currentActivePanel !== 'horarios') return;
    legajosAvisados.add(legajo);
    showNotification(`<i class="bi bi-fingerprint me-1"></i>Marcó el legajo <strong>${escapeHtml(legajo)}</strong>, que no está cargado en Personal. La marca queda guardada: cargá ese número en el DNI o legajo del operario y se registra sola.`, 'warning', 10000);
}

function avisarMarcaLector(op, resultado) {
    if (state.currentActivePanel !== 'horarios') return;
    const icono = '<i class="bi bi-fingerprint me-1"></i>';
    const { accion, hora, turno } = resultado;
    if (accion === 'entrada') {
        showNotification(`${icono}<strong>${escapeHtml(op.nombre)}</strong>: entrada ${hora}, turno ${escapeHtml(turno.nombre)}, ${describirLlegada(turno)}.`,
            { presente: 'success', tolerancia: 'info', tarde: 'warning' }[turno.estado]);
    } else if (accion === 'entrada_adicional') {
        showNotification(`${icono}<strong>${escapeHtml(op.nombre)}</strong>: entrada ${hora} a un turno adicional (${escapeHtml(turno.nombre)}). Sus horas quedan como extras a aprobar.`, 'info', 8000);
    } else if (ACCIONES_MARCA[accion]) {
        showNotification(icono + mensajeMarca(op.nombre, accion, hora, resultado.datos), accion === 'salida' ? 'success' : 'info');
    } else if (TEXTO_RESULTADO_LECTOR[accion] && accion !== 'repetida') {
        showNotification(`${icono}<strong>${escapeHtml(op.nombre)}</strong>: ${TEXTO_RESULTADO_LECTOR[accion]}.`, 'warning');
    }
}

// ---- Pantalla "Marcas del lector": todo lo que llegó del lector en un día y qué se hizo con cada marca ----
// Sirve para saber dónde se perdió una marca: si no está acá, el lector no la mandó.
const TEXTO_MARCA_LECTOR = {
    ...TEXTO_RESULTADO_LECTOR,
    entrada: 'entrada', entrada_adicional: 'entrada a un turno adicional', descanso: 'empezó el descanso',
    fin_descanso: 'volvió del descanso', salida: 'salida',
    reloj_del_lector: 'el lector la mandó con la fecha mal: revisá la fecha y hora del lector y cargala a mano',
    evento_20: 'el lector la rechazó: marcó de nuevo muy seguido', evento_21: 'el lector la rechazó: fuera del horario permitido',
    evento_22: 'el lector la rechazó: horario no válido', evento_23: 'el lector la rechazó: sin permiso de acceso',
    evento_27: 'el lector no reconoció la huella o la tarjeta'
};
const MARCAS_BIEN = ['entrada', 'entrada_adicional', 'descanso', 'fin_descanso', 'salida', 'salida_autorizada', 'repetida'];
// Un salto más grande que esto es que el lector reinició la numeración, no marcas perdidas.
const MAXIMO_SALTO_NUMERACION = 100;

function modalMarcasLector() {
    let el = document.getElementById('modalMarcasLector');
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal fade';
    el.id = 'modalMarcasLector';
    el.tabIndex = -1;
    el.setAttribute('aria-labelledby', 'marcas-titulo');
    el.innerHTML = `
        <div class="modal-dialog modal-lg modal-dialog-scrollable">
            <div class="modal-content">
                <div class="modal-header">
                    <h5 class="modal-title" id="marcas-titulo"><i class="bi bi-fingerprint me-2"></i>Marcas del lector</h5>
                    <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Cerrar"></button>
                </div>
                <div class="modal-body">
                    <div class="d-flex gap-2 flex-wrap align-items-end mb-3">
                        <div><label class="form-label mb-1" for="marcas-fecha">Día</label><input type="date" class="form-control" id="marcas-fecha"></div>
                        <div class="flex-grow-1"><label class="form-label mb-1" for="marcas-buscar">Persona o legajo</label><input type="search" class="form-control" id="marcas-buscar" placeholder="Todos"></div>
                        <button type="button" class="btn btn-outline-secondary" id="marcas-actualizar"><i class="bi bi-arrow-clockwise me-1"></i>Actualizar</button>
                    </div>
                    <div id="marcas-resumen" class="mb-2" aria-live="polite"></div>
                    <div class="table-responsive"><table class="table table-sm align-middle mb-0"><thead><tr>
                        <th>Hora</th><th>Persona</th><th>Qué se hizo</th><th>Llegó</th><th class="text-end">N.º</th></tr></thead><tbody id="marcas-filas"></tbody></table></div>
                </div>
            </div>
        </div>`;
    document.body.appendChild(el);
    el.querySelector('#marcas-fecha').addEventListener('change', cargarMarcasDelDia);
    el.querySelector('#marcas-actualizar').addEventListener('click', cargarMarcasDelDia);
    el.querySelector('#marcas-buscar').addEventListener('input', pintarMarcasDelDia);
    return el;
}

let marcasDelDia = [];
async function cargarMarcasDelDia() {
    const fecha = document.getElementById('marcas-fecha').value;
    if (!fecha) return;
    const filas = document.getElementById('marcas-filas');
    document.getElementById('marcas-resumen').textContent = '';
    filas.innerHTML = '<tr><td colspan="5" class="text-muted">Cargando…</td></tr>';
    try {
        const marcas = getUserCollection('marcasLector');
        const inicio = momentoDe(fecha, '00:00');
        const fin = momentoDe(sumarDias(fecha, 1), '00:00');
        // Las marcadas ese día y también las que llegaron ese día con otra fecha (reloj del lector mal puesto).
        const [porHora, porLlegada] = await Promise.all([
            getDocs(query(marcas, where('fechaHora', '>=', `${fecha}T00:00:00`), where('fechaHora', '<', `${sumarDias(fecha, 1)}T00:00:00`))),
            getDocs(query(marcas, where('recibidaEn', '>=', inicio), where('recibidaEn', '<', fin)))
        ]);
        if (document.getElementById('marcas-fecha').value !== fecha) return;
        const todas = new Map([...porHora.docs, ...porLlegada.docs].map(d => [d.id, { id: d.id, ...d.data() }]));
        marcasDelDia = [...todas.values()].sort((a, b) => String(a.fechaHora).localeCompare(String(b.fechaHora)));
        pintarMarcasDelDia();
    } catch (e) {
        console.error('No se pudieron leer las marcas del lector', e);
        filas.innerHTML = '<tr><td colspan="5" class="text-danger">No se pudieron leer las marcas. Revisá la conexión y tocá Actualizar.</td></tr>';
    }
}

// Números que el lector usó entre la primera y la última marca del día y que no llegaron.
function numerosFaltantes(marcas) {
    const porLector = new Map();
    marcas.forEach(m => {
        const n = Number(m.indice);
        if (!m.indice || !Number.isInteger(n)) return;
        if (!porLector.has(m.dispositivo)) porLector.set(m.dispositivo, new Set());
        porLector.get(m.dispositivo).add(n);
    });
    const faltan = [];
    porLector.forEach(numeros => {
        const orden = [...numeros].sort((a, b) => a - b);
        for (let i = 1; i < orden.length; i++) {
            if (orden[i] - orden[i - 1] > MAXIMO_SALTO_NUMERACION) continue;
            for (let n = orden[i - 1] + 1; n < orden[i]; n++) faltan.push(n);
        }
    });
    return faltan;
}

function pintarMarcasDelDia() {
    const fecha = document.getElementById('marcas-fecha').value;
    const termino = textoBusqueda(document.getElementById('marcas-buscar').value.trim());
    const filas = marcasDelDia.map(m => {
        const op = m.legajo ? buscarOperarioPorLegajo(String(m.legajo)) : null;
        const persona = op?.nombre || m.operarioNombre || (m.legajo ? `Legajo ${m.legajo} (no está en Personal)` : 'Sin identificar');
        return { m, persona };
    }).filter(f => !termino || textoBusqueda(f.persona).includes(termino) || textoBusqueda(f.m.legajo).includes(termino));

    const faltan = numerosFaltantes(marcasDelDia.filter(m => String(m.fechaHora).startsWith(fecha)));
    const problemas = marcasDelDia.filter(m => m.procesada && !MARCAS_BIEN.includes(m.resultado)).length;
    document.getElementById('marcas-resumen').innerHTML = `
        <div>${plural(marcasDelDia.length, 'marca')} ${marcasDelDia.length === 1 ? 'llegó' : 'llegaron'} del lector${problemas ? `, <strong>${problemas} sin cargar en la planilla</strong>` : ''}.</div>
        ${faltan.length ? `<div class="alert alert-warning py-2 mt-2 mb-0">El lector numeró <strong>${plural(faltan.length, 'registro')}</strong> que no ${faltan.length === 1 ? 'llegó' : 'llegaron'} acá (n.º ${faltan.slice(0, 15).join(', ')}${faltan.length > 15 ? '…' : ''}). Puede ser una marca perdida o un aviso del lector que no es una marca.</div>` : ''}`;

    document.getElementById('marcas-filas').innerHTML = filas.map(({ m, persona }) => {
        const bien = MARCAS_BIEN.includes(m.resultado);
        const texto = !m.procesada ? 'esperando a procesarse' : TEXTO_MARCA_LECTOR[m.resultado] || `el lector avisó: ${m.resultado || 'sin dato'}`;
        const dia = String(m.fechaHora).slice(0, 10);
        const recibida = m.recibidaEn?.toDate ? m.recibidaEn.toDate() : null;
        return `<tr>
            <td><strong>${escapeHtml(String(m.fechaHora).slice(11, 19))}</strong>${dia !== fecha ? `<small class="d-block text-danger">${escapeHtml(formatearFechaCorta(dia))}</small>` : ''}</td>
            <td>${escapeHtml(persona)}${m.legajo ? `<small class="d-block text-muted">Legajo ${escapeHtml(m.legajo)}</small>` : ''}</td>
            <td class="${bien ? '' : 'text-warning-emphasis fw-semibold'}">${escapeHtml(texto)}</td>
            <td>${recibida ? `${horaDe(recibida)}${fechaISO(recibida) !== fecha ? `<small class="d-block text-muted">${escapeHtml(formatearFechaCorta(fechaISO(recibida)))}</small>` : ''}` : '—'}</td>
            <td class="text-end text-muted">${escapeHtml(m.indice || '—')}</td></tr>`;
    }).join('') || `<tr><td colspan="5" class="text-muted">${termino ? 'No llegó ninguna marca de esa persona ese día: el lector no la mandó.' : 'No llegó ninguna marca ese día.'}</td></tr>`;
}

window.horariosAbrirMarcasLector = function() {
    const el = modalMarcasLector();
    document.getElementById('marcas-fecha').value = fechaISO(ahora());
    document.getElementById('marcas-buscar').value = '';
    bootstrap.Modal.getOrCreateInstance(el).show();
    cargarMarcasDelDia();
};

// ══════════════════════════════════════════════════════════════════════════════
// VISTA 2: REPORTE POR OPERARIO
// ══════════════════════════════════════════════════════════════════════════════

// Incluye a operarios eliminados que dejaron historial, para que su reporte siga disponible.
function operariosParaReporte() {
    const conocidos = new Set(state.operariosData.map(op => op.id));
    const eliminados = new Map();
    state.asistenciaData.forEach(r => {
        if (r.operarioId && !conocidos.has(r.operarioId) && !eliminados.has(r.operarioId)) {
            eliminados.set(r.operarioId, { id: r.operarioId, nombre: r.operarioNombre || 'Operario eliminado', puesto: r.operarioPuesto || '', eliminado: true, activo: false });
        }
    });
    return ordenarPorNombre([...state.operariosData, ...eliminados.values()]);
}

// El espacio del nombre mide lo que el nombre más largo: así la flecha de la derecha no se mueve al cambiar.
let lienzoMedicion = null;
function fijarAnchoDelNombre(operarios) {
    const h4 = document.getElementById('horarios-reporte-nombre-operario');
    if (!h4 || !operarios.length) return;
    lienzoMedicion = lienzoMedicion || document.createElement('canvas');
    const ctx = lienzoMedicion.getContext('2d');
    const estilo = getComputedStyle(h4);
    ctx.font = `${estilo.fontWeight} ${estilo.fontSize} ${estilo.fontFamily}`;
    const ancho = Math.max(...operarios.map(op => ctx.measureText(String(op.nombre || '')).width));
    h4.style.minWidth = `${Math.ceil(ancho) + 2}px`;
}

export function renderizarReportesOperario() {
    const select = document.getElementById('horarios-reporte-operario-select');
    if (!select) return;

    const operarios = operariosParaReporte();
    if (!operarios.some(op => op.id === state.horariosReporteOperarioId)) {
        state.horariosReporteOperarioId = operarios[0]?.id || '';
    }

    select.innerHTML = operarios.length
        ? operarios.map(op => {
            const extra = op.eliminado ? ' (eliminado)' : op.activo === false ? ' (inactivo)' : '';
            return `<option value="${op.id}">${escapeHtml(op.nombre)}${op.puesto ? ` · ${escapeHtml(op.puesto)}` : ''}${extra}</option>`;
        }).join('')
        : '<option value="">No hay operarios cargados</option>';
    fijarAnchoDelNombre(operarios);
    select.value = state.horariosReporteOperarioId;

    actualizarRangoFechasReporte();
    actualizarVistaReporteSeleccionado();
}

function actualizarRangoFechasReporte() {
    const preset = state.horariosReporteRango || 'mes_actual';
    const momento = ahora();
    const hoy = fechaISO(momento);
    let desde = '';
    let hasta = hoy;

    if (preset === 'mes_actual') {
        desde = fechaISO(new Date(momento.getFullYear(), momento.getMonth(), 1));
        hasta = fechaISO(new Date(momento.getFullYear(), momento.getMonth() + 1, 0));
    } else if (preset === 'mes_anterior') {
        desde = fechaISO(new Date(momento.getFullYear(), momento.getMonth() - 1, 1));
        hasta = fechaISO(new Date(momento.getFullYear(), momento.getMonth(), 0));
    } else if (preset === 'ultimos_30') {
        desde = sumarDias(hoy, -30);
    } else if (preset === 'este_ano') {
        desde = `${momento.getFullYear()}-01-01`;
        hasta = `${momento.getFullYear()}-12-31`;
    } else if (preset === 'todo') {
        hasta = '';
    } else if (preset === 'personalizado') {
        desde = state.horariosReporteDesde || sumarDias(hoy, -30);
        hasta = state.horariosReporteHasta || hoy;
    }

    state.horariosReporteDesde = desde;
    state.horariosReporteHasta = hasta;

    const inputDesde = document.getElementById('horarios-reporte-desde');
    const inputHasta = document.getElementById('horarios-reporte-hasta');
    const selectRango = document.getElementById('horarios-reporte-rango-select');
    const contCustom = document.getElementById('horarios-reporte-fechas-custom');
    if (inputDesde) inputDesde.value = desde;
    if (inputHasta) inputHasta.value = hasta;
    if (selectRango) selectRango.value = preset;
    if (contCustom) contCustom.style.display = preset === 'personalizado' ? 'flex' : 'none';
}

window.horariosCambiarPresetRangoReporte = function(preset) {
    state.horariosReporteRango = preset;
    actualizarRangoFechasReporte();
    actualizarVistaReporteSeleccionado();
};

window.horariosCambiarOperarioReporte = function(operarioId) {
    const operarios = operariosParaReporte();
    const desde = operarios.findIndex(op => op.id === state.horariosReporteOperarioId);
    const hasta = operarios.findIndex(op => op.id === operarioId);
    direccionCambioOperario = hasta >= desde ? 1 : -1;
    state.horariosReporteOperarioId = operarioId;
    actualizarVistaReporteSeleccionado();
};

window.horariosMoverOperarioReporte = function(delta) {
    const operarios = operariosParaReporte();
    if (operarios.length === 0) return;
    const actual = operarios.findIndex(op => op.id === state.horariosReporteOperarioId);
    direccionCambioOperario = delta >= 0 ? 1 : -1;
    state.horariosReporteOperarioId = operarios[(actual + delta + operarios.length) % operarios.length].id;
    const select = document.getElementById('horarios-reporte-operario-select');
    if (select) select.value = state.horariosReporteOperarioId;
    actualizarVistaReporteSeleccionado();
};

window.horariosCambiarFechasCustom = function() {
    state.horariosReporteDesde = document.getElementById('horarios-reporte-desde')?.value || '';
    state.horariosReporteHasta = document.getElementById('horarios-reporte-hasta')?.value || '';
    actualizarVistaReporteSeleccionado();
};

// ---- Detalle día por día: se abre y se cierra; se recuerda cómo lo dejó cada uno ----
const CLAVE_DETALLE_ABIERTO = 'horariosDetalleAbierto';
function detalleAbierto() {
    try { return localStorage.getItem(CLAVE_DETALLE_ABIERTO) === '1'; } catch (e) { return false; }
}
function abrirDetalle(abrir) {
    const cuerpo = document.getElementById('horarios-detalle-cuerpo');
    const boton = document.getElementById('horarios-detalle-alternar');
    if (!cuerpo || !boton) return;
    cuerpo.hidden = !abrir;
    boton.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    document.getElementById('horarios-detalle-card')?.classList.toggle('abierto', abrir);
    try { localStorage.setItem(CLAVE_DETALLE_ABIERTO, abrir ? '1' : '0'); } catch (e) { /* sin almacenamiento */ }
}
window.horariosAlternarDetalle = function() {
    abrirDetalle(document.getElementById('horarios-detalle-cuerpo')?.hidden);
};

// ---- Torta del período: cuánto del tiempo en fábrica fue trabajo, descanso o salidas ----
// En fábrica = de la llegada a la salida (la marcada o, si no se marcó, la del turno).
function tiemposDelPeriodo(registros) {
    const t = { fabrica: 0, descanso: 0, afuera: 0, dias: 0 };
    registros.forEach(r => {
        if (!esPresencia(r.estado) || !r.entrada || !r.salida) return;
        const enFabrica = minutosDesdeEntrada(r.entrada, r.salida);
        if (!enFabrica || enFabrica > LIMITE_JORNADA_MIN) return;
        t.fabrica += enFabrica;
        t.descanso += Math.min(enFabrica, minutosDescansoDe(r.entrada, descansosDe(r)));
        t.afuera += Math.min(enFabrica, minutosFueraDe(r.entrada, salidasDe(r)));
        t.dias++;
    });
    t.trabajo = Math.max(0, t.fabrica - t.descanso - t.afuera);
    return t;
}

function renderizarTortaReporte(registros) {
    const torta = document.getElementById('horarios-reporte-torta');
    const leyenda = document.getElementById('horarios-torta-leyenda');
    if (!torta || !leyenda) return;
    const t = tiemposDelPeriodo(registros);
    const reloj = min => horaReloj(min / 60);
    const partes = [
        { clave: 'trabajo', label: 'Trabajado', min: t.trabajo, color: 'var(--hor-presente)' },
        { clave: 'descanso', label: 'Descanso', min: t.descanso, color: 'var(--hor-justificada)' },
        { clave: 'afuera', label: 'Salidas', min: t.afuera, color: 'var(--hor-salida)' }
    ];

    escribirTexto('horarios-torta-total', `${reloj(t.fabrica)} h`);
    if (!t.fabrica) {
        torta.style.background = 'conic-gradient(var(--hor-linea) 0 100%)';
        leyenda.innerHTML = '<li class="hor-torta-vacia">Sin días trabajados en el período.</li>';
        torta.setAttribute('aria-label', 'Sin días trabajados en el período');
        return;
    }

    let acumulado = 0;
    const tramos = partes.filter(p => p.min > 0).map(p => {
        const desde = acumulado;
        acumulado += (p.min / t.fabrica) * 100;
        return `${p.color} ${desde.toFixed(2)}% ${acumulado.toFixed(2)}%`;
    });
    torta.style.background = `conic-gradient(${tramos.join(', ')})`;
    torta.setAttribute('aria-label', `En fábrica ${reloj(t.fabrica)} horas: ${partes.map(p => `${p.label} ${reloj(p.min)}`).join(', ')}`);

    leyenda.innerHTML = partes
        .filter(p => p.min > 0 || p.clave !== 'afuera')
        .map(p => `
            <li style="--color:${p.color}">
                <span class="hor-torta-punto"></span>
                <span>${p.label}</span>
                <strong>${reloj(p.min)} h</strong>
                <small>${formatCantidad((p.min / t.fabrica) * 100, 0)}%</small>
            </li>`).join('')
        + `<li class="hor-torta-total"><span></span><span>En fábrica · ${t.dias} día(s)</span><strong>${reloj(t.fabrica)} h</strong><small>~${reloj(t.fabrica / t.dias)} por día</small></li>`;
}

window.horariosFiltrarReporte = function(filtro) {
    filtroReporte = filtroReporte === filtro ? '' : filtro;
    // Al filtrar con una tarjeta se abre el detalle, que es donde se ve el resultado.
    if (filtroReporte) abrirDetalle(true);
    actualizarVistaReporteSeleccionado();
};

function registrosDelOperario(operarioId, desde, hasta) {
    return state.asistenciaData.filter(a => a.operarioId === operarioId && (!desde || a.fecha >= desde) && (!hasta || a.fecha <= hasta));
}

// Totales del equipo en el mes en curso; null mientras la asistencia no llegó de la base.
export function resumenEquipoDelMes() {
    if (!asistenciaCargada) return null;
    const mes = fechaISO(ahora()).slice(0, 7);
    const registros = state.asistenciaData.filter(a => String(a.fecha).startsWith(mes));
    return { ...calcularResumen(registros), dias: registros.length };
}

function calcularResumen(registros) {
    const r = { presentes: 0, tolerancias: 0, tardes: 0, minutosTarde: 0, justificadas: 0, injustificadas: 0, francos: 0, horasNormales: 0, horasExtras: 0, extrasPendientes: 0, diasExtrasPendientes: 0, diasConSalidas: 0, retiros: 0 };
    registros.forEach(reg => {
        // Un turno adicional no es otro día: solo suma sus horas extras (si están aprobadas).
        if (esTurnoAdicional(reg)) {
            r.horasExtras += extrasQueCuentan(reg);
            if (estadoExtras(reg) === 'pendiente') {
                r.extrasPendientes += parseCantidad(reg.horasExtras);
                r.diasExtrasPendientes++;
            }
            return;
        }
        const salidas = salidasDe(reg);
        if (salidas.length) r.diasConSalidas++;
        if (salidaEnCurso(salidas)) r.retiros++;
        if (reg.estado === 'presente') r.presentes++;
        else if (reg.estado === 'tolerancia') r.tolerancias++;
        else if (reg.estado === 'tarde') {
            r.tardes++;
            r.minutosTarde += parseCantidad(reg.minutosTarde);
        } else if (reg.estado === 'falta_justificada') r.justificadas++;
        else if (reg.estado === 'falta_injustificada') r.injustificadas++;
        else if (reg.estado === 'franco') r.francos++;
        r.horasNormales += parseCantidad(reg.horasTrabajadas);
        // Solo suman las extras aprobadas; las pendientes se informan aparte.
        r.horasExtras += extrasQueCuentan(reg);
        if (estadoExtras(reg) === 'pendiente') {
            r.extrasPendientes += parseCantidad(reg.horasExtras);
            r.diasExtrasPendientes++;
        }
    });
    r.trabajados = r.presentes + r.tolerancias + r.tardes;
    const laborables = r.trabajados + r.justificadas + r.injustificadas;
    r.presentismo = laborables > 0 ? (r.trabajados / laborables) * 100 : null;
    return r;
}

function actualizarVistaReporteSeleccionado() {
    const operarios = operariosParaReporte();
    // Nunca queda en blanco: si el elegido no está (todavía no cargó, se eliminó), se muestra el primero.
    if (!operarios.some(o => o.id === state.horariosReporteOperarioId) && operarios.length) {
        state.horariosReporteOperarioId = operarios[0].id;
        const select = document.getElementById('horarios-reporte-operario-select');
        if (select && [...select.options].some(o => o.value === operarios[0].id)) select.value = operarios[0].id;
    }
    const opId = state.horariosReporteOperarioId;
    const op = operarios.find(o => o.id === opId);

    document.getElementById('horarios-reporte-vacio').style.display = op ? 'none' : 'block';
    document.getElementById('horarios-reporte-contenido').style.display = op ? 'block' : 'none';
    document.getElementById('horarios-reporte-perfil-card').style.display = op ? '' : 'none';
    document.getElementById('horarios-reporte-calendario-card').style.display = op ? '' : 'none';
    if (!op) return;

    const desde = state.horariosReporteDesde;
    const hasta = state.horariosReporteHasta;
    const registros = registrosDelOperario(opId, desde, hasta).sort((a, b) => b.fecha.localeCompare(a.fecha) || esTurnoAdicional(b) - esTurnoAdicional(a));
    const resumen = calcularResumen(registros);
    const sinConfirmar = faltasSinConfirmar(op, desde, hasta, registros);

    // Cada parte por separado: si una falla con algún dato raro, las demás se muestran igual.
    const partes = [
        ['perfil', () => renderizarPerfilReporte(op, resumen)],
        ['totales', () => renderizarKpisReporte(resumen)],
        ['calendario', () => renderizarCalendario(registros, desde, hasta, sinConfirmar)],
        ['gráfico', () => renderizarTortaReporte(registros)],
        ['detalle por día', () => renderizarHistorialReporte(registros, sinConfirmar)]
    ];
    for (const [nombre, renderizar] of partes) {
        try {
            renderizar();
        } catch (e) {
            console.error(`No se pudo mostrar ${nombre} del reporte de ${op.nombre}`, e);
        }
    }
}

// ---- Faltas sin confirmar ----
// Un día laborable ya pasado en que el operario no tiene ningún registro (no marcó ni se cargó nada) es una falta,
// pero el motivo lo confirma una persona: justificada, injustificada o franco.
const fechaDeValor = valor => {
    const fecha = valor?.toDate ? valor.toDate() : valor instanceof Date ? valor : null;
    return fecha && !isNaN(fecha) ? fechaISO(fecha) : '';
};

// Desde cuándo se le pueden contar faltas: desde que se lo cargó en Personal, pero nunca antes
// del primer día que se usó el control horario (así no aparecen faltas de cuando el sistema no existía).
function inicioDeFaltas(op) {
    const fechas = state.asistenciaData.map(a => a.fecha).filter(Boolean).sort();
    const primeroDelSistema = fechas[0] || '';
    // Primer día que vino a trabajar. Las faltas confirmadas no cuentan: si no, al confirmar una
    // desaparecerían las anteriores que todavía están sin confirmar.
    const primeroDelOperario = state.asistenciaData
        .filter(a => a.operarioId === op.id && !AUSENCIAS.includes(a.estado))
        .map(a => a.fecha).sort()[0] || '';
    const alta = fechaDeValor(op.creadoEn) || primeroDelOperario || primeroDelSistema;
    if (!primeroDelSistema) return '';
    return alta > primeroDelSistema ? alta : primeroDelSistema;
}

function faltasSinConfirmar(op, desde, hasta, registros) {
    if (!op || op.eliminado || op.activo === false) return [];
    const inicio = [desde, inicioDeFaltas(op)].filter(Boolean).sort().pop();
    const ayer = sumarDias(fechaISO(ahora()), -1);
    const fin = hasta && hasta < ayer ? hasta : ayer;
    if (!inicio || inicio > fin) return [];
    const cargados = new Set(registros.map(r => r.fecha));
    const dias = [];
    for (let fecha = inicio; fecha <= fin && dias.length < 400; fecha = sumarDias(fecha, 1)) {
        if (!cargados.has(fecha) && reglaDelOperario(op.id, fecha).laborable) dias.push(fecha);
    }
    return dias.reverse();
}

// ---- Falta injustificada automática ----
// Todo día laborable ya pasado sin marcas ni registro queda solo como falta injustificada ("automatica: true"),
// así cuenta en los totales desde el primer momento. Después se puede cambiar a justificada o franco.
// Si una marca del lector llega tarde para ese día, la marca se registra encima (ver procesarMarcaLector).
const esFaltaAutomatica = r => r?.automatica && r.estado === 'falta_injustificada';
const MAXIMO_FALTAS_POR_VUELTA = 200;
const faltasEnCreacion = new Set();
let temporizadorFaltas = null;

function programarFaltasAutomaticas() {
    clearTimeout(temporizadorFaltas);
    temporizadorFaltas = setTimeout(crearFaltasAutomaticas, 2000);
}

// Faltas que el sistema puso solo, un sábado, a quien viene del turno noche: no correspondían. Se quitan
// únicamente las automáticas que nadie tocó (sin observación, certificado ni cambio a mano).
async function quitarFaltasDelSabadoNoche() {
    const sinTocar = r => esFaltaAutomatica(r) && !r.observaciones && !r.motivo && !r.ausenciaId && !r.adjuntos?.length;
    const sobrantes = state.asistenciaData.filter(r => sinTocar(r) && reglaDelOperario(r.operarioId, r.fecha).tipo === 'sabado_libre');
    for (const { id } of sobrantes) {
        try {
            await runTransaction(state.db, async tx => {
                const ref = doc(getUserCollection('asistencia'), id);
                const snap = await tx.get(ref);
                if (snap.exists() && sinTocar(snap.data())) tx.delete(ref);
            });
        } catch (e) {
            console.error('No se pudo quitar la falta del sábado', id, e);
        }
    }
}

async function crearFaltasAutomaticas() {
    if (!personalCargado || !asistenciaCargada || !configCargada || !state.usuario) return;
    // Hasta medir la hora del servidor (o recién despertada de una suspensión) no se crea nada: "ayer" podría ser otro día.
    if (!relojConfirmado()) {
        setTimeout(programarFaltasAutomaticas, 60 * 1000);
        return;
    }
    // Las crea solo quien gestiona el horario (no hace falta que lo hagan todas las computadoras).
    if (window.pestanaHorarioPermitida?.('reportes') === false) return;
    await quitarFaltasDelSabadoNoche();
    const pendientes = [];
    state.operariosData.forEach(op => {
        const registros = state.asistenciaData.filter(a => a.operarioId === op.id);
        faltasSinConfirmar(op, '', '', registros).forEach(fecha => {
            const id = `${fecha}_${op.id}`;
            if (!faltasEnCreacion.has(id)) pendientes.push({ op, fecha, id });
        });
    });
    for (const { op, fecha, id } of pendientes.slice(0, MAXIMO_FALTAS_POR_VUELTA)) {
        faltasEnCreacion.add(id);
        try {
            await runTransaction(state.db, async tx => {
                const ref = doc(getUserCollection('asistencia'), id);
                if ((await tx.get(ref)).exists()) return;   // otra computadora ya cargó algo ese día
                tx.set(ref, {
                    operarioId: op.id,
                    operarioNombre: op.nombre,
                    operarioPuesto: op.puesto || '',
                    fecha,
                    estado: 'falta_injustificada',
                    turno: '',
                    entrada: '',
                    salida: '',
                    horasTrabajadas: 0,
                    minutosTarde: 0,
                    horasExtras: 0,
                    observaciones: '',
                    motivo: '',
                    automatica: true,
                    actualizadoEn: ahora()
                });
            });
        } catch (e) {
            console.error('No se pudo registrar la falta automática', id, e);
        } finally {
            faltasEnCreacion.delete(id);
        }
    }
}

// Una falta injustificada (la que pone el sistema o una cargada a mano) se puede cambiar a justificada o franco.
function botonesCambiarFalta(operarioId, fecha) {
    const boton = (css, icono, texto, accion, titulo) => `
        <button type="button" class="btn btn-sm hor-cambiar-falta hor-cambiar-${css}" title="${titulo}" onclick="${accion}">
            <i class="bi ${icono} me-1"></i>${texto}
        </button>`;
    return `<div class="hor-cambiar-falta-grupo">
        ${boton('justificada', ESTADOS.falta_justificada.icon, 'Justificar', `horariosAbrirFaltaJustificada('${operarioId}', '${fecha}')`, 'Pasar a falta justificada (con certificado, uno o varios días)')}
        ${boton('franco', ESTADOS.franco.icon, 'Franco', `horariosAbrirFranco('${operarioId}', '${fecha}')`, 'Pasar a franco (pago o no)')}
    </div>`;
}

// Día sin marcas que el sistema todavía no llegó a guardar (se guarda solo en segundos): se ve igual que la falta.
function filaFaltaSinRegistro(fecha, operarioId) {
    return `
        <tr>
            <td data-label="Fecha"><strong>${formatearFechaCorta(fecha)}</strong></td>
            <td data-label="Turno">—</td>
            <td data-label="Estado"><span class="badge badge-asistencia-injustificada"><i class="bi ${ESTADOS.falta_injustificada.icon} me-1"></i>Falta injustificada</span>
                <small class="d-block text-muted mt-1">Sin marcas</small></td>
            <td data-label="Horario">—</td>
            <td data-label="Horas" class="text-end">${horasTexto(0)}</td>
            <td data-label="Extras" class="text-end">—</td>
            <td data-label="Tardanza" class="text-center">—</td>
            <td data-label="Descanso" class="text-center">—</td>
            <td data-label="Observaciones">${botonesCambiarFalta(operarioId, fecha)}</td>
            <td class="text-center">
                <button class="btn btn-sm btn-outline-primary py-0 px-2" title="Cargar el día a mano (por ejemplo, si vino)" aria-label="Cargar el ${formatearFechaCorta(fecha)} a mano" onclick="horariosAbrirModalNuevaAsistencia('${fecha}')">
                    <i class="bi bi-pencil-fill" style="font-size:0.75rem;"></i>
                </button>
            </td>
        </tr>`;
}
// ---- Falta justificada, franco y certificados de uno o varios días ----
// Una sola ventana para tres casos:
// - "Justificar" (en la falta injustificada, la planilla o el lápiz): marca los días como falta justificada y, si está, adjunta el certificado.
// - "Franco" (en la falta injustificada, la planilla o el lápiz): marca los días como franco, pago (cuenta las horas de la jornada) o no.
// - "Cargar certificado" (desde el reporte): un certificado suelto. Por ejemplo, vino, se retiró por malestar
//   y trae certificado por 2 días: el día que vino queda como está y se le adjunta; el siguiente queda como falta justificada.
// Una falta injustificada que ya estaba en esos días se reemplaza. Todos los días quedan vinculados
// (comparten "ausenciaId") y el archivo se guarda una sola vez.
const MAXIMO_DIAS_AUSENCIA = 60;
let ausenciaEnCarga = null;   // { operarioId, modo: 'falta' | 'certificado' | 'franco', reemplazar: Set de ids }
const deshacerAusencias = new Map();   // ausenciaId → lo necesario para deshacer la última carga

function modalFaltaJustificada() {
    let el = document.getElementById('modalFaltaJustificada');
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal fade';
    el.id = 'modalFaltaJustificada';
    el.tabIndex = -1;
    el.setAttribute('aria-labelledby', 'fj-titulo');
    el.innerHTML = `
        <div class="modal-dialog modal-dialog-centered">
            <div class="modal-content">
                <div class="modal-header">
                    <h5 class="modal-title" id="fj-titulo"></h5>
                    <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Cerrar"></button>
                </div>
                <div class="modal-body">
                    <p class="fw-semibold mb-3" id="fj-operario"></p>
                    <div class="row g-2 mb-2">
                        <div class="col-7">
                            <label class="form-label mb-1" for="fj-desde">Desde</label>
                            <input type="date" class="form-control" id="fj-desde" oninput="horariosActualizarDiasAusencia()">
                        </div>
                        <div class="col-5">
                            <label class="form-label mb-1" for="fj-dias" id="fj-dias-label">Cantidad de días</label>
                            <input type="number" class="form-control" id="fj-dias" min="1" max="${MAXIMO_DIAS_AUSENCIA}" value="1" inputmode="numeric" oninput="horariosActualizarDiasAusencia()">
                        </div>
                    </div>
                    <div class="form-text mb-2" id="fj-ayuda-dias"></div>
                    <div class="hor-fj-dias mb-3" id="fj-vista" aria-live="polite"></div>

                    <div class="hor-fj-pago mb-3" id="fj-pago-grupo">
                        <div class="fw-semibold mb-1">¿El franco es pago?</div>
                        <div class="form-check">
                            <input class="form-check-input" type="radio" name="fj-pago" id="fj-pago-si" value="si" onchange="horariosActualizarDiasAusencia()">
                            <label class="form-check-label" for="fj-pago-si">Sí, pago: cuenta las horas de su jornada como trabajadas</label>
                        </div>
                        <div class="form-check">
                            <input class="form-check-input" type="radio" name="fj-pago" id="fj-pago-no" value="no" checked onchange="horariosActualizarDiasAusencia()">
                            <label class="form-check-label" for="fj-pago-no">No pago: no suma horas</label>
                        </div>
                    </div>

                    <label class="form-label mb-1" for="fj-motivo">Motivo (opcional)</label>
                    <input type="text" class="form-control mb-3" id="fj-motivo" maxlength="120">

                    <div class="hor-fj-certificado">
                        <div class="fw-semibold mb-1"><i class="bi bi-paperclip me-1"></i>Certificado</div>
                        <input type="file" class="form-control mb-2" id="fj-archivo" accept="application/pdf,image/*" aria-label="Archivo del certificado" onchange="horariosActualizarDiasAusencia()">
                        <input type="url" class="form-control mb-2" id="fj-link" placeholder="…o pegá un link (https://…)" aria-label="Link del certificado" oninput="horariosActualizarDiasAusencia()">
                        <input type="text" class="form-control" id="fj-descripcion" maxlength="80" placeholder="Descripción (opcional)" aria-label="Descripción del certificado">
                        <div class="form-text" id="fj-ayuda-despues">¿No lo tenés todavía? Guardá igual y adjuntalo después con el clip <i class="bi bi-paperclip"></i> en cualquiera de esos días: queda para todos.</div>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
                    <button type="button" class="btn btn-primary" id="fj-guardar" onclick="horariosGuardarFaltaJustificada()">
                        <i class="bi bi-check-lg me-1"></i>Guardar
                    </button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(el);
    return el;
}

const hayCertificadoElegido = () => ausenciaEnCarga?.modo !== 'franco'
    && !!(document.getElementById('fj-archivo')?.files?.[0] || document.getElementById('fj-link')?.value.trim());
const francoPago = () => !!document.getElementById('fj-pago-si')?.checked;
const estadoDeLaCarga = () => ausenciaEnCarga?.modo === 'franco' ? 'franco' : 'falta_justificada';

// Horas de un franco pago: las de la jornada de ese día (el sábado, la del mediodía si corresponde),
// según el turno en que viene trabajando el operario.
function horasFrancoPago(operarioId, fecha) {
    const ultimo = state.asistenciaData
        .filter(a => a.operarioId === operarioId && a.entrada && esPresencia(a.estado))
        .sort((a, b) => a.fecha.localeCompare(b.fecha)).pop();
    const regla = reglaDelDia(fecha, ultimo ? turnoDeEntrada(ultimo.entrada, ultimo.turno) : null);
    return Number((regla.jornadaMin / 60).toFixed(2));
}

// Qué pasa con cada día: se marca (falta justificada o franco), se le adjunta el certificado, o se saltea.
function diasDeLaAusencia(operarioId, desde, cantidad, conCertificado) {
    const dias = [];
    if (!desde || !(cantidad >= 1)) return dias;
    const nuevo = ESTADOS[estadoDeLaCarga()].label.toLowerCase();
    for (let i = 0; i < Math.min(cantidad, MAXIMO_DIAS_AUSENCIA); i++) {
        const fecha = sumarDias(desde, i);
        const regla = reglaDelOperario(operarioId, fecha);
        const reg = state.asistenciaData.find(a => a.operarioId === operarioId && a.fecha === fecha && !esTurnoAdicional(a));
        const estado = reg ? ESTADOS[reg.estado]?.label.toLowerCase() || 'registro' : '';
        // Una falta injustificada (la que pone el sistema o una confirmada) se reemplaza; también el día
        // que se eligió cambiar desde el lápiz.
        const reemplaza = reg && (reg.estado === 'falta_injustificada' || ausenciaEnCarga?.reemplazar?.has(reg.id));
        if (reemplaza) dias.push({ fecha, reg, accion: 'marcar', detalle: `${estado} → ${nuevo}` });
        else if (reg) dias.push({ fecha, reg, accion: conCertificado ? 'adjuntar' : 'saltear', detalle: conCertificado ? `${estado}, se adjunta` : `ya tiene ${estado}` });
        else if (!regla.laborable) dias.push({ fecha, accion: 'saltear', detalle: { feriado: 'feriado', sabado_libre: 'sábado, turno noche' }[regla.tipo] || 'domingo' });
        else dias.push({ fecha, accion: 'marcar', detalle: '' });
    }
    return dias;
}

function leerDiasAusencia() {
    const desde = document.getElementById('fj-desde').value;
    const cantidad = parseInt(document.getElementById('fj-dias').value, 10);
    return diasDeLaAusencia(ausenciaEnCarga?.operarioId, desde, cantidad, hayCertificadoElegido());
}

const plural = (n, palabra) => `${n} ${palabra}${n === 1 ? '' : 's'}`;

window.horariosActualizarDiasAusencia = function() {
    const vista = document.getElementById('fj-vista');
    if (!vista || !ausenciaEnCarga) return;
    const franco = ausenciaEnCarga.modo === 'franco';
    const dias = leerDiasAusencia();
    const aMarcar = dias.filter(d => d.accion === 'marcar');
    const marcar = aMarcar.length;
    const adjuntar = dias.filter(d => d.accion === 'adjuntar').length;
    const conRegistro = dias.filter(d => d.reg && d.accion === 'saltear').length;
    const comoQue = franco ? `franco${francoPago() ? ' pago' : ' no pago'}` : 'falta justificada';
    const partes = [
        marcar ? `<strong>${plural(marcar, 'día')}</strong> como ${comoQue}` : '',
        adjuntar ? `el certificado a <strong>${plural(adjuntar, 'día')}</strong> que ya ${adjuntar === 1 ? 'tiene' : 'tienen'} registro` : ''
    ].filter(Boolean);
    let resumen = partes.length
        ? `Se ${marcar ? `marca${marcar === 1 ? '' : 'n'} ${partes[0]}${partes[1] ? ` y se adjunta ${partes[1]}` : ''}` : `adjunta ${partes[0]}`}.`
        : conRegistro && !franco && !hayCertificadoElegido() ? 'Esos días ya tienen registro: elegí el certificado para adjuntárselo.' : 'No hay días para cargar.';
    if (franco && marcar && francoPago()) {
        const horas = aMarcar.reduce((total, d) => total + horasFrancoPago(ausenciaEnCarga.operarioId, d.fecha), 0);
        resumen += ` Suma <strong>${horasTexto(horas)}</strong> trabajadas.`;
    }
    vista.innerHTML = dias.length
        ? `<div class="d-flex flex-wrap gap-1 mb-1">${dias.map(d => `
              <span class="hor-fj-dia hor-fj-dia-${d.accion}" title="${{ marcar: `Queda como ${comoQue}`, adjuntar: 'Se le adjunta el certificado', saltear: 'No se toca' }[d.accion]}">
                  ${formatearFechaCorta(d.fecha).replace(/\/\d{4}$/, '')}${d.detalle ? ` · ${escapeHtml(d.detalle)}` : ''}
              </span>`).join('')}</div>
           <small class="text-muted">${resumen}</small>`
        : '';
    const certificadoObligatorio = ausenciaEnCarga.modo === 'certificado';
    document.getElementById('fj-guardar').disabled = !(marcar || adjuntar) || (certificadoObligatorio && !hayCertificadoElegido());
};

const TEXTOS_VENTANA = {
    falta: {
        titulo: '<i class="bi bi-file-earmark-check-fill me-2"></i>Falta justificada',
        dias: 'Días del certificado',
        ayuda: 'Días corridos, como dice el certificado. Domingos y feriados no se marcan. Una falta injustificada en esos días pasa a justificada; a los días que vino solo se les adjunta el certificado.',
        motivo: 'Ej.: Gripe, turno médico, ART…'
    },
    certificado: {
        titulo: '<i class="bi bi-paperclip me-2"></i>Cargar certificado',
        dias: 'Días del certificado',
        ayuda: 'Días corridos, como dice el certificado. Los días sin registro o con falta injustificada quedan como falta justificada (salvo domingos y feriados); a los que ya tienen registro, por ejemplo el día que vino y se retiró, solo se les adjunta el certificado.',
        motivo: 'Ej.: Gripe, turno médico, ART…'
    },
    franco: {
        titulo: '<i class="bi bi-cup-hot-fill me-2"></i>Franco',
        dias: 'Días de franco',
        ayuda: 'Días corridos. Domingos y feriados no se marcan. Una falta injustificada en esos días pasa a franco.',
        motivo: 'Ej.: Franco compensatorio, vacaciones, trámite…'
    }
};

function abrirVentanaAusencia(operarioId, fecha, { modo, motivo = '', reemplazar = [] }) {
    const op = state.operariosData.find(o => o.id === operarioId);
    if (!op) return;
    ausenciaEnCarga = { operarioId, modo, reemplazar: new Set(reemplazar) };
    const textos = TEXTOS_VENTANA[modo];
    const el = modalFaltaJustificada();
    document.getElementById('fj-titulo').innerHTML = textos.titulo;
    document.getElementById('fj-dias-label').textContent = textos.dias;
    document.getElementById('fj-ayuda-dias').textContent = textos.ayuda;
    document.getElementById('fj-motivo').placeholder = textos.motivo;
    document.getElementById('fj-operario').textContent = op.nombre;
    document.getElementById('fj-desde').value = fecha;
    document.getElementById('fj-dias').value = 1;
    document.getElementById('fj-motivo').value = motivo;
    document.getElementById('fj-pago-no').checked = true;
    document.getElementById('fj-pago-grupo').style.display = modo === 'franco' ? '' : 'none';
    document.getElementById('fj-ayuda-despues').style.display = modo === 'falta' ? '' : 'none';
    ['fj-archivo', 'fj-link', 'fj-descripcion'].forEach(id => { document.getElementById(id).value = ''; });
    // Los certificados solo los cargan quienes gestionan el horario (las reglas no dejan a los demás).
    const puedeAdjuntar = window.pestanaHorarioPermitida?.('reportes') !== false;
    el.querySelector('.hor-fj-certificado').style.display = modo !== 'franco' && puedeAdjuntar ? '' : 'none';
    window.horariosActualizarDiasAusencia();
    bootstrap.Modal.getOrCreateInstance(el).show();
}

window.horariosAbrirFaltaJustificada = (operarioId, fecha, motivo = '', { reemplazar = [] } = {}) =>
    abrirVentanaAusencia(operarioId, fecha, { modo: 'falta', motivo, reemplazar });

window.horariosAbrirFranco = (operarioId, fecha, { motivo = '', reemplazar = [] } = {}) =>
    abrirVentanaAusencia(operarioId, fecha, { modo: 'franco', motivo, reemplazar });

// Certificado suelto para el operario del reporte. Arranca en el último día cargado o, si no hay, hoy.
window.horariosAbrirCertificado = function() {
    const operarioId = state.horariosReporteOperarioId;
    if (!operarioId) {
        showAlert('Elegí un operario.', 'warning');
        return;
    }
    const ultimo = state.asistenciaData.filter(a => a.operarioId === operarioId && !esFaltaAutomatica(a)).map(a => a.fecha).sort().pop();
    abrirVentanaAusencia(operarioId, ultimo || fechaISO(ahora()), { modo: 'certificado' });
};

window.horariosGuardarFaltaJustificada = async function() {
    const op = state.operariosData.find(o => o.id === ausenciaEnCarga?.operarioId);
    if (!op) return;
    const modo = ausenciaEnCarga.modo;
    const estadoNuevo = estadoDeLaCarga();
    const pago = modo === 'franco' && francoPago();
    const dias = leerDiasAusencia();
    const aMarcar = dias.filter(d => d.accion === 'marcar');
    const aAdjuntar = dias.filter(d => d.accion === 'adjuntar');
    if (!aMarcar.length && !aAdjuntar.length) return;
    const conCertificado = hayCertificadoElegido();
    const archivo = conCertificado ? document.getElementById('fj-archivo').files?.[0] : null;
    const textoLink = conCertificado ? document.getElementById('fj-link').value.trim() : '';
    const descripcion = document.getElementById('fj-descripcion').value.trim();
    const motivo = document.getElementById('fj-motivo').value.trim();
    if (modo === 'certificado' && !archivo && !textoLink) {
        showAlert('Elegí el archivo o pegá el link del certificado.', 'warning');
        return;
    }
    const problema = problemaDelAdjunto(archivo, textoLink);
    if (problema) {
        showAlert(problema, 'warning');
        return;
    }

    const boton = document.getElementById('fj-guardar');
    const textoBoton = boton.innerHTML;
    boton.disabled = true;
    boton.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>${archivo ? 'Subiendo…' : 'Guardando…'}`;
    try {
        // Qué hacer con cada día se decidió con lo que muestra la pantalla: se comprueba que en la base siga igual.
        await verificarSinCambios([...aMarcar, ...aAdjuntar].map(({ fecha, reg }) => ({ id: reg?.id || `${fecha}_${op.id}`, version: versionDe(reg) })));
        const batch = writeBatch(state.db);
        const adjuntos = archivo || textoLink
            ? await prepararAdjuntos({ archivo, textoLink, descripcion, operarioId: op.id, fecha: dias[0].fecha }, batch)
            : [];
        const desde = dias[0].fecha;
        const hasta = dias[dias.length - 1].fecha;
        const ausenciaId = `aus_${op.id}_${desde}_${ahoraMs().toString(36)}`;
        const grupo = { ausenciaId, ausenciaDesde: desde, ausenciaHasta: hasta, ausenciaDias: dias.length };
        aMarcar.forEach(({ fecha, reg }) => {
            const { id: _id, ...anterior } = reg || {};
            batch.set(doc(getUserCollection('asistencia'), reg?.id || `${fecha}_${op.id}`), {
                operarioId: op.id,
                operarioNombre: op.nombre,
                operarioPuesto: op.puesto || '',
                fecha,
                estado: estadoNuevo,
                turno: '',
                entrada: '',
                salida: '',
                horasTrabajadas: pago ? horasFrancoPago(op.id, fecha) : 0,
                minutosTarde: 0,
                horasExtras: 0,
                observaciones: motivo,
                motivo,
                pago,
                automatica: false,
                ...grupo,
                // Un día que se reemplaza conserva lo que ya tenía adjunto.
                adjuntos: [...(anterior.adjuntos || []), ...adjuntos],
                confirmadaPor: state.usuario?.usuario || '',
                actualizadoEn: ahora()
            });
        });
        // Los días que ya tienen registro no se tocan: solo se les suma el certificado (y quedan en el grupo si no estaban en otro).
        aAdjuntar.forEach(({ reg }) => {
            batch.update(doc(getUserCollection('asistencia'), reg.id), {
                adjuntos: [...(reg.adjuntos || []), ...adjuntos],
                ...(reg.ausenciaId ? {} : grupo)
            });
        });
        await batch.commit();
        deshacerAusencias.set(ausenciaId, {
            creados: aMarcar.filter(d => !d.reg).map(({ fecha }) => `${fecha}_${op.id}`),
            reemplazados: aMarcar.filter(d => d.reg).map(({ reg }) => { const { id, ...datos } = reg; return { id, datos }; }),
            actualizados: aAdjuntar.map(({ reg }) => ({ id: reg.id, adjuntos: reg.adjuntos || [], sinGrupo: !reg.ausenciaId })),
            archivos: adjuntos.filter(a => !a.link)
        });
        bootstrap.Modal.getInstance(document.getElementById('modalFaltaJustificada'))?.hide();

        const rango = lista => lista.length > 1
            ? `del ${formatearFechaCorta(lista[0].fecha)} al ${formatearFechaCorta(lista[lista.length - 1].fecha)}`
            : `el ${formatearFechaCorta(lista[0].fecha)}`;
        const comoQue = modo === 'franco' ? `franco${pago ? ' pago' : ' no pago'}` : 'falta justificada';
        const texto = [
            aMarcar.length ? `${comoQue} ${rango(aMarcar)}${aMarcar.length > 1 ? ` (${aMarcar.length} días)` : ''}` : '',
            aAdjuntar.length ? `certificado adjunto ${rango(aAdjuntar)}` : ''
        ].filter(Boolean).join(' y ');
        const sinCertificado = modo === 'falta' && aMarcar.length && !adjuntos.length ? ', sin certificado por ahora' : '';
        showNotification(`<strong>${escapeHtml(op.nombre)}</strong>: ${texto}${sinCertificado}.
            <button type="button" class="hor-deshacer" onclick="horariosDeshacerAusencia('${ausenciaId}', this)">Deshacer</button>`, 'info', 10000);
    } catch (e) {
        console.error('Error guardando la ausencia:', e);
        showAlert(e.paraMostrar ? e.message : 'No se pudo guardar. Revisá la conexión y volvé a intentar.', e.paraMostrar ? 'warning' : 'danger');
    } finally {
        boton.disabled = false;
        boton.innerHTML = textoBoton;
    }
};

// Deshace la última carga: borra los días creados, devuelve los reemplazados a como estaban,
// les saca el certificado a los que ya existían y borra el archivo.
window.horariosDeshacerAusencia = async function(ausenciaId, boton) {
    const carga = deshacerAusencias.get(ausenciaId);
    if (!carga) return;
    boton.disabled = true;
    try {
        const batch = writeBatch(state.db);
        carga.creados.forEach(id => batch.delete(doc(getUserCollection('asistencia'), id)));
        carga.reemplazados.forEach(({ id, datos }) => batch.set(doc(getUserCollection('asistencia'), id), datos));
        carga.actualizados.forEach(({ id, adjuntos, sinGrupo }) => batch.update(doc(getUserCollection('asistencia'), id), {
            adjuntos,
            ...(sinGrupo ? { ausenciaId: null, ausenciaDesde: null, ausenciaHasta: null, ausenciaDias: null } : {})
        }));
        carga.archivos.forEach(adj => {
            for (let n = 0; n < (adj.partes || 1); n++) batch.delete(doc(getUserCollection('adjuntos'), `${adj.id}_${n}`));
        });
        await batch.commit();
        deshacerAusencias.delete(ausenciaId);
        const toast = boton.closest('.toast');
        if (toast) bootstrap.Toast.getOrCreateInstance(toast).hide();
    } catch (e) {
        console.error('Error deshaciendo la ausencia:', e);
        boton.disabled = false;
        showAlert('No se pudo deshacer.', 'danger');
    }
};
// Al cambiar de operario, el nombre sale deslizándose y desvaneciéndose, y entra el siguiente desde el otro lado.
let direccionCambioOperario = 1;
let cambioOperarioEnCurso = 0;
function cambiarConDeslizamiento(elementos, aplicar, direccion) {
    const sinMovimiento = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (sinMovimiento || !elementos.every(el => el?.animate)) {
        aplicar();
        return;
    }
    const turno = ++cambioOperarioEnCurso;
    const salida = elementos.map(el => el.animate(
        [{ opacity: 1, transform: 'translateX(0)' }, { opacity: 0, transform: `translateX(${-direccion * 22}px)` }],
        { duration: 150, easing: 'ease-in', fill: 'forwards' }
    ));
    // Si la animación no llega a terminar (pestaña en segundo plano), el cambio se aplica igual.
    const terminoSalida = Promise.race([
        Promise.all(salida.map(a => a.finished)).catch(() => {}),
        new Promise(resolver => setTimeout(resolver, 300))
    ]);
    terminoSalida.then(() => {
        if (turno !== cambioOperarioEnCurso) return; // llegó otro cambio: ese se encarga
        aplicar();
        elementos.forEach(el => {
            el.getAnimations().forEach(a => a.cancel());
            el.animate(
                [{ opacity: 0, transform: `translateX(${direccion * 22}px)` }, { opacity: 1, transform: 'translateX(0)' }],
                { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
            );
        });
    });
}

function renderizarPerfilReporte(op, resumen) {
    const dato = (etiqueta, valor) => valor ? `<span><small>${etiqueta}</small>${escapeHtml(valor)}</span>` : '';
    const avatar = document.getElementById('horarios-reporte-avatar');
    const nombre = document.getElementById('horarios-reporte-nombre-operario');
    const info = document.getElementById('horarios-reporte-info-operario');
    const aplicar = () => {
        avatar.textContent = iniciales(op.nombre);
        nombre.textContent = op.nombre;
        nombre.dataset.operarioId = op.id;
        info.innerHTML = [
            dato('Puesto', op.puesto),
            dato('DNI / Legajo', op.dni),
            dato('Teléfono', op.telefono),
            op.eliminado ? dato('Situación', 'Eliminado del personal') : op.activo === false ? dato('Situación', 'Inactivo') : ''
        ].join('');
    };
    const cambio = nombre.dataset.operarioId && nombre.dataset.operarioId !== op.id;
    if (cambio) cambiarConDeslizamiento([avatar, nombre, info], aplicar, direccionCambioOperario);
    else aplicar();

    document.getElementById('rep-kpi-porcentaje-asistencia').textContent = resumen.presentismo === null ? '—' : `${formatCantidad(resumen.presentismo, 1)}%`;
    document.getElementById('rep-presentismo-barra').style.width = `${resumen.presentismo || 0}%`;
}

function renderizarKpisReporte(r) {
    escribirTexto('rep-kpi-dias-trabajados', r.trabajados);
    escribirTexto('rep-kpi-horas-normales', horasTexto(r.horasNormales));
    escribirTexto('rep-kpi-horas-extras', horasExtraTexto(r.horasExtras));
    escribirTexto('rep-kpi-extras-detalle', r.diasExtrasPendientes
        ? `+${horasExtraTexto(r.extrasPendientes)} a aprobar (${r.diasExtrasPendientes} día${r.diasExtrasPendientes === 1 ? '' : 's'})`
        : 'Aprobadas');
    document.getElementById('rep-kpi-extras-detalle')?.classList.toggle('hor-kpi-aviso', r.diasExtrasPendientes > 0);
    escribirTexto('rep-kpi-tolerancias', r.tolerancias);
    escribirTexto('rep-kpi-tardes', r.tardes);
    escribirTexto('rep-kpi-tardes-detalle', r.minutosTarde > 0 ? `${formatearMinutos(r.minutosTarde)} en total` : 'Sin demoras');
    escribirTexto('rep-kpi-justificadas', r.justificadas);
    escribirTexto('rep-kpi-injustificadas', r.injustificadas);
    escribirTexto('rep-kpi-francos', r.francos);
    escribirTexto('rep-kpi-salidas', r.diasConSalidas);
    escribirTexto('rep-kpi-salidas-detalle', r.retiros ? `${r.retiros} sin volver` : r.diasConSalidas ? 'Siempre volvió' : 'Sin salidas');
}

function renderizarCalendario(registros, desde, hasta, sinConfirmar = []) {
    const pendientes = new Set(sinConfirmar);
    const cont = document.getElementById('horarios-reporte-calendario');
    const titulo = document.getElementById('horarios-cal-titulo');
    const anterior = document.getElementById('horarios-cal-anterior');
    const siguiente = document.getElementById('horarios-cal-siguiente');
    if (!cont) return;

    // Un día, un casillero: manda el registro principal (el turno adicional se ve en el detalle).
    const porFecha = new Map(registros.filter(r => !esTurnoAdicional(r)).map(r => [r.fecha, r]));
    const fechas = [...porFecha.keys()].sort();
    const hoy = fechaISO(ahora());
    const inicio = desde || fechas[0];
    let fin = hasta || fechas[fechas.length - 1];
    if (fin && fin > hoy) fin = hoy;

    mesesCalendario = [];
    if (!inicio || !fin || inicio > fin) {
        titulo.textContent = 'Calendario';
        anterior.style.visibility = siguiente.style.visibility = 'hidden';
        cont.innerHTML = '<p class="hor-vacio mb-0">No hay días para mostrar en este período.</p>';
        return;
    }

    const cursor = new Date(Number(inicio.slice(0, 4)), Number(inicio.slice(5, 7)) - 1, 1);
    const ultimo = new Date(Number(fin.slice(0, 4)), Number(fin.slice(5, 7)) - 1, 1);
    while (cursor <= ultimo) {
        mesesCalendario.push(fechaISO(cursor).slice(0, 7));
        cursor.setMonth(cursor.getMonth() + 1);
    }
    if (!mesesCalendario.includes(mesCalendario)) mesCalendario = mesesCalendario[mesesCalendario.length - 1];

    const posicion = mesesCalendario.indexOf(mesCalendario);
    const variosMeses = mesesCalendario.length > 1;
    anterior.style.visibility = siguiente.style.visibility = variosMeses ? 'visible' : 'hidden';
    anterior.disabled = posicion === 0;
    siguiente.disabled = posicion === mesesCalendario.length - 1;

    const nombresMes = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const celdasSemana = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(d => `<span class="hor-cal-sem">${d}</span>`).join('');

    const y = Number(mesCalendario.slice(0, 4));
    const m = Number(mesCalendario.slice(5, 7)) - 1;
    const totalDias = new Date(y, m + 1, 0).getDate();
    const offset = (new Date(y, m, 1).getDay() + 6) % 7;
    let celdas = '<span class="hor-cal-hueco"></span>'.repeat(offset);

    for (let dia = 1; dia <= totalDias; dia++) {
        const fecha = fechaISO(new Date(y, m, dia));
        const reg = porFecha.get(fecha);
        const enRango = (!desde || fecha >= desde) && (!hasta || fecha <= hasta) && fecha <= hoy;
        // Un día sin marcas que el sistema todavía no guardó ya se ve como falta injustificada.
        const css = reg ? ESTADOS[reg.estado]?.css || 'pendiente' : pendientes.has(fecha) ? 'injustificada' : 'vacio';
        const salidas = reg ? salidasDe(reg) : [];
        const conSalida = salidas.length ? ' hor-cal-con-salida' : '';
        // Domingos y feriados se marcan siempre, también los días que todavía no llegaron.
        const feriado = feriadoDe(fecha);
        const esDomingo = new Date(y, m, dia).getDay() === 0;
        const claseDia = feriado ? ' hor-cal-feriado' : esDomingo ? ' hor-cal-domingo' : '';
        const textoDia = feriado ? ` (feriado: ${feriado.nombre})` : esDomingo ? ' (domingo)' : '';
        const descripcion = reg
            ? `${formatearFechaCorta(fecha)}${textoDia}: ${ESTADOS[reg.estado]?.label || reg.estado}${esFaltaAutomatica(reg) ? ' (sin marcas)' : ''}${reg.estado === 'franco' && reg.pago ? ' pago' : ''}${salidas.length ? `, ${salidas.map(s => textoSalida(s)).join('; ')}` : ''}. Clic para editar.`
            : pendientes.has(fecha)
                ? `${formatearFechaCorta(fecha)}: falta injustificada (sin marcas). Clic para cargar el día.`
                : `${formatearFechaCorta(fecha)}${textoDia}: sin cargar. Clic para cargar.`;
        const accion = reg ? `horariosAbrirModalEditarAsistencia('${reg.id}')` : `horariosAbrirModalNuevaAsistencia('${fecha}')`;
        celdas += enRango
            ? `<button type="button" class="hor-cal-dia hor-cal-${css}${conSalida}${claseDia}${fecha === hoy ? ' hor-cal-hoy' : ''}" title="${escapeHtml(descripcion)}" aria-label="${escapeHtml(descripcion)}" onclick="${accion}">${dia}</button>`
            : `<span class="hor-cal-dia hor-cal-fuera${claseDia}"${textoDia ? ` title="${escapeHtml(formatearFechaCorta(fecha) + textoDia)}"` : ''}>${dia}</span>`;
    }

    titulo.textContent = `${nombresMes[m]} ${y}`;
    cont.innerHTML = `<div class="hor-cal-grid" style="--semanas:${Math.ceil((offset + totalDias) / 7)}">${celdasSemana}${celdas}</div>`;
}

window.horariosMoverMesCalendario = function(delta) {
    const destino = mesesCalendario[mesesCalendario.indexOf(mesCalendario) + delta];
    if (!destino) return;
    mesCalendario = destino;
    actualizarVistaReporteSeleccionado();
};

// Entrada a salida, con el descanso y una nota cuando la salida no se marcó (se tomó el turno completo).
function textoSalidaAutorizada(r) {
    const a = r.salidaAutorizada;
    return a ? `Salida ${r.salidaMarcada || ''} autorizada por ${a.por || a.legajo || ''}${a.hora ? ` (tarjeta ${a.hora})` : ''}` : '';
}

function textoDescansos(r) {
    return descansosDe(r).map(textoDescanso).join(' · ');
}

// Minutos de descanso del día; si quedó abierto (no se marcó la vuelta), se avisa.
function htmlMinutosDescanso(r) {
    const descansos = descansosDe(r);
    if (!r.entrada || !descansos.length) return '—';
    const minutos = minutosDescansoDe(r.entrada, descansos);
    if (descansoEnCurso(descansos)) return `<span class="badge badge-asistencia-pendiente" title="Empezó a las ${escapeHtml(descansos[descansos.length - 1].inicio)} y no se marcó la vuelta">Sin cerrar</span>`;
    const auto = descansos.some(d => d.automatico);
    const excedido = descansos.reduce((t, d) => t + (parseCantidad(d.excedidoMin) || 0), 0);
    if (auto) return `<span class="badge badge-asistencia-tarde" title="No marcó la vuelta: se cerró automáticamente">${minutos} min · auto</span>`;
    if (excedido) return `<span class="badge badge-asistencia-tarde" title="Se pasó ${excedido} min del descanso">${minutos} min</span>`;
    return `<span class="badge badge-asistencia-justificada">${minutos} min</span>`;
}

function htmlHorario(r) {
    if (!r.entrada || !r.salida) return '—';
    const sinMarcar = esPresencia(r.estado) && !r.salidaMarcada && !salidaEnCurso(salidasDe(r));
    const descansos = textoDescansos(r);
    return `<span class="text-nowrap">${escapeHtml(r.entrada)} a ${escapeHtml(r.salida)}</span>`
        + (sinMarcar ? '<br><small class="text-muted">Salida sin marcar: turno completo</small>' : '')
        + (r.salidaAutorizada ? `<br><small class="text-muted"><i class="bi bi-person-check me-1"></i>${escapeHtml(textoSalidaAutorizada(r))}</small>` : '')
        + (descansos ?`<br><small class="text-muted"><i class="bi bi-cup-hot me-1"></i>${escapeHtml(descansos)}</small>` : '');
}

function renderizarHistorialReporte(registros, sinConfirmar = []) {
    const tbody = document.getElementById('horarios-reporte-tbody');
    const footer = document.getElementById('horarios-reporte-footer');
    const filtroActivo = document.getElementById('horarios-reporte-filtro-activo');
    if (!tbody) return;

    document.querySelectorAll('#horarios-vista-reportes .hor-kpi[data-filtro]').forEach(tarjeta => {
        tarjeta.setAttribute('aria-pressed', tarjeta.dataset.filtro === filtroReporte ? 'true' : 'false');
    });

    const filtro = FILTROS_REPORTE[filtroReporte];
    filtroActivo.style.display = filtro ? 'inline-flex' : 'none';
    filtroActivo.innerHTML = filtro ? `${filtro.label}<i class="bi bi-x-lg"></i>` : '';

    const visibles = filtro ? registros.filter(filtro.coincide) : registros;
    // Las faltas sin confirmar se ven siempre sin filtro, y también al filtrar por faltas.
    const pendientes = !filtro || ['falta_injustificada', 'falta_justificada', 'franco'].includes(filtroReporte) ? sinConfirmar : [];
    const opId = state.horariosReporteOperarioId;
    footer.textContent = `${visibles.length} de ${registros.length} día(s) cargados en el período.`;
    escribirTexto('horarios-detalle-cuenta', filtro ? `(${visibles.length} de ${registros.length})` : `(${registros.length} día${registros.length === 1 ? '' : 's'})`);
    abrirDetalle(filtro ? true : detalleAbierto());

    if (visibles.length === 0 && pendientes.length === 0) {
        tbody.innerHTML = `<tr><td colspan="10" class="hor-vacio">${registros.length ? 'No hay días con este filtro.' : 'Sin registros en el período seleccionado.'}</td></tr>`;
        return;
    }

    const filas = [
        ...visibles.map(r => ({ fecha: r.fecha, r })),
        ...pendientes.map(fecha => ({ fecha, r: null }))
    // Más nuevo arriba: en el mismo día, el turno adicional (posterior) va encima del principal.
    ].sort((a, b) => b.fecha.localeCompare(a.fecha) || esTurnoAdicional(b.r) - esTurnoAdicional(a.r));

    tbody.innerHTML = filas.map(({ fecha, r }) => {
        if (!r) return filaFaltaSinRegistro(fecha, opId);
        const info = ESTADOS[r.estado] || ESTADOS.sin_registrar;
        const tarde = parseCantidad(r.minutosTarde);
        const tolerancia = parseCantidad(r.minutosTolerancia);
        return `
            <tr>
                <td data-label="Fecha"><strong>${formatearFechaCorta(r.fecha)}</strong></td>
                <td data-label="Turno">${escapeHtml(turnoDeRegistro(r)) || '—'}${esTurnoAdicional(r) ? '<small class="d-block hor-texto-extra">Turno adicional</small>' : ''}</td>
                <td data-label="Estado"><span class="badge badge-asistencia-${info.css}"><i class="bi ${info.icon} me-1"></i>${info.label}</span>${r.estado === 'franco'
                    ? `<small class="d-block text-muted mt-1">${r.pago ? 'Pago: cuenta sus horas' : 'No pago'}</small>`
                    : esFaltaAutomatica(r) ? '<small class="d-block text-muted mt-1">Sin marcas</small>' : ''}</td>
                <td data-label="Horario">${htmlHorario(r)}</td>
                <td data-label="Horas" class="text-end">${horasTexto(r.horasTrabajadas)}</td>
                <td data-label="Extras" class="text-end">${htmlCeldaExtras(r)}</td>
                <td data-label="Tardanza" class="text-center">${tarde > 0 ? `<span class="badge badge-asistencia-tarde">${formatearMinutos(tarde)}</span>` : tolerancia > 0 ? `<span class="badge badge-asistencia-tolerancia">${formatearMinutos(tolerancia)}</span>` : '—'}</td>
                <td data-label="Descanso" class="text-center">${htmlMinutosDescanso(r)}</td>
                <td data-label="Observaciones">${r.observaciones || r.motivo || (!salidasDe(r).length && r.estado !== 'falta_injustificada') ? `<small>${escapeHtml(r.observaciones || r.motivo || '—')}</small>` : ''}${htmlSalidas(salidasDe(r))}${r.ausenciaId && r.ausenciaDesde !== r.ausenciaHasta
                    ? `<small class="d-block text-muted"><i class="bi bi-link-45deg"></i> Ausencia del ${formatearFechaCorta(r.ausenciaDesde)} al ${formatearFechaCorta(r.ausenciaHasta)}</small>` : ''}${htmlAdjuntos(r)}${r.estado === 'falta_injustificada' ? botonesCambiarFalta(opId, r.fecha) : ''}</td>
                <td class="text-center">
                    ${botonAdjuntos(r)}
                    <button class="btn btn-sm btn-outline-primary py-0 px-2" title="Editar registro" aria-label="Editar registro del ${formatearFechaCorta(r.fecha)}" onclick="horariosAbrirModalEditarAsistencia('${r.id}')">
                        <i class="bi bi-pencil-fill" style="font-size:0.75rem;"></i>
                    </button>
                    ${esPresencia(r.estado) && !esTurnoAdicional(r) && !state.asistenciaData.some(a => a.id === idAsistencia(r.fecha, r.operarioId, true))
                        ? `<button class="btn btn-sm btn-outline-secondary py-0 px-2 mt-1 d-block mx-auto" title="Agregar un turno adicional este día (cubrió otro turno)" aria-label="Agregar turno adicional el ${formatearFechaCorta(r.fecha)}" onclick="horariosAbrirTurnoAdicionalDia('${r.operarioId}', '${r.fecha}')">
                        <i class="bi bi-plus-lg" style="font-size:0.75rem;"></i>
                    </button>` : ''}
                </td>
            </tr>`;
    }).join('');
}

window.horariosExportarCSV = function() {
    const op = operariosParaReporte().find(o => o.id === state.horariosReporteOperarioId);
    if (!op) {
        showAlert('Seleccioná un operario para exportar.', 'warning');
        return;
    }

    const desde = state.horariosReporteDesde;
    const hasta = state.horariosReporteHasta;
    const registros = registrosDelOperario(op.id, desde, hasta).sort((a, b) => a.fecha.localeCompare(b.fecha) || esTurnoAdicional(a) - esTurnoAdicional(b));
    if (registros.length === 0) {
        showAlert('No hay registros para exportar en este período.', 'warning');
        return;
    }

    // Formato para Excel en español: separador ";" y coma decimal. El apóstrofe evita que un texto se tome como fórmula.
    const celda = valor => {
        const texto = String(valor ?? '');
        return `"${(/^[=+\-@]/.test(texto) ? `'${texto}` : texto).replace(/"/g, '""')}"`;
    };
    const numero = valor => formatCantidad(parseCantidad(valor), 2).replace('.', ',');
    const filas = [
        ['Fecha', 'Turno', 'Estado', 'Entrada', 'Salida', 'Horas normales', 'Horas extras aprobadas', 'Extras sin aprobar', 'Minutos tarde', 'Descanso', 'Salidas durante la jornada', 'Observaciones'].map(celda).join(';'),
        ...registros.map(r => [
            celda(formatearFechaCorta(r.fecha)),
            celda(`${turnoDeRegistro(r) || ''}${esTurnoAdicional(r) ? ' (turno adicional)' : ''}`),
            celda(ESTADOS[r.estado]?.label || r.estado),
            celda(r.entrada),
            celda(r.salida),
            celda(horaReloj(r.horasTrabajadas)),
            celda(extrasQueCuentan(r) > 0 ? horasExtraTexto(extrasQueCuentan(r)) : ''),
            celda(estadoExtras(r) === 'pendiente' || estadoExtras(r) === 'rechazada' ? textoExtras(r) : ''),
            numero(r.minutosTarde),
            celda(textoDescansos(r)),
            celda([...salidasDe(r).map(s => textoSalida(s)), ...(r.salidaAutorizada ? [textoSalidaAutorizada(r)] : [])].join(' | ')),
            celda(r.observaciones || r.motivo)
        ].join(';'))
    ];

    const blob = new Blob(['﻿' + filas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = `asistencia_${String(op.nombre).replace(/[^\p{L}\p{N}]+/gu, '_')}_${desde || 'inicio'}_a_${hasta || 'hoy'}.csv`;
    enlace.click();
    URL.revokeObjectURL(url);
};

window.horariosImprimirReporte = function() {
    const op = operariosParaReporte().find(o => o.id === state.horariosReporteOperarioId);
    if (!op) {
        showAlert('Seleccioná un operario para imprimir el reporte.', 'warning');
        return;
    }

    const desde = state.horariosReporteDesde;
    const hasta = state.horariosReporteHasta;
    const registros = registrosDelOperario(op.id, desde, hasta).sort((a, b) => a.fecha.localeCompare(b.fecha) || esTurnoAdicional(a) - esTurnoAdicional(b));
    const r = calcularResumen(registros);

    let cont = document.getElementById('horarios-print-container');
    if (!cont) {
        cont = document.createElement('div');
        cont.id = 'horarios-print-container';
        document.body.appendChild(cont);
    }

    const emision = ahora().toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const kpi = (valor, etiqueta) => `<div class="hor-print-kpi"><strong>${valor}</strong><span>${etiqueta}</span></div>`;

    cont.innerHTML = `
        <header class="hor-print-header">
            <div>
                <h2>INDUPAK - LOGÍSTICA &amp; CONTROL</h2>
                <p>Reporte de asistencia, horarios y horas extras</p>
            </div>
            <small>Emitido: ${emision}</small>
        </header>
        <div class="hor-print-datos">
            <strong>Operario:</strong> ${escapeHtml(op.nombre)} &nbsp;|&nbsp;
            <strong>Puesto:</strong> ${escapeHtml(op.puesto || 'General')} &nbsp;|&nbsp;
            <strong>DNI/Legajo:</strong> ${escapeHtml(op.dni || '—')} &nbsp;|&nbsp;
            <strong>Período:</strong> ${desde ? formatearFechaCorta(desde) : 'Inicio'} al ${hasta ? formatearFechaCorta(hasta) : 'hoy'}
        </div>
        <div class="hor-print-kpis">
            ${kpi(r.trabajados, 'Días trabajados')}
            ${kpi(horasTexto(r.horasNormales), 'Horas normales')}
            ${kpi(horasExtraTexto(r.horasExtras), 'Horas extras')}
            ${kpi(r.tolerancias, 'En tolerancia')}
            ${kpi(`${r.tardes} (${formatearMinutos(r.minutosTarde)})`, 'Llegadas tarde')}
            ${kpi(r.justificadas, 'Faltas justif.')}
            ${kpi(r.injustificadas, 'Faltas injust.')}
            ${kpi(r.francos, 'Francos / Lic.')}
            ${kpi(r.presentismo === null ? '—' : `${formatCantidad(r.presentismo, 1)}%`, 'Presentismo')}
        </div>
        <table class="hor-print-tabla">
            <thead><tr><th>Fecha</th><th>Turno</th><th>Estado</th><th>Horario</th><th>Hs norm.</th><th>Hs extras</th><th>Tarde</th><th>Observaciones / Motivo</th></tr></thead>
            <tbody>
                ${registros.map(reg => `<tr>
                    <td>${formatearFechaCorta(reg.fecha)}</td>
                    <td>${escapeHtml(turnoDeRegistro(reg)) || '—'}${esTurnoAdicional(reg) ? ' (adicional)' : ''}</td>
                    <td>${ESTADOS[reg.estado]?.label || escapeHtml(reg.estado)}</td>
                    <td>${reg.entrada && reg.salida ? `${reg.entrada} a ${reg.salida}` : '—'}</td>
                    <td>${horaReloj(reg.horasTrabajadas)}</td>
                    <td>${estadoExtras(reg) === 'aprobada' ? `+${horasExtraTexto(reg.horasExtras)}` : textoExtras(reg) || '—'}</td>
                    <td>${parseCantidad(reg.minutosTarde) > 0 ? formatearMinutos(parseCantidad(reg.minutosTarde)) : '—'}</td>
                    <td>${escapeHtml([...salidasDe(reg).map(s => textoSalida(s)), reg.observaciones || reg.motivo].filter(Boolean).join(' · ') || '—')}</td>
                </tr>`).join('') || '<tr><td colspan="8">Sin registros en el período.</td></tr>'}
            </tbody>
        </table>
        <footer class="hor-print-firmas"><div>Firma del responsable</div><div>Firma del operario</div></footer>`;

    document.body.classList.add('imprimiendo-horarios');
    window.addEventListener('afterprint', () => document.body.classList.remove('imprimiendo-horarios'), { once: true });
    window.print();
};

// ══════════════════════════════════════════════════════════════════════════════
// VISTA 3: GESTIÓN DE PERSONAL
// ══════════════════════════════════════════════════════════════════════════════

export function renderizarTablaPersonal() {
    const tbody = document.getElementById('horarios-personal-tbody');
    const footer = document.getElementById('horarios-personal-footer');
    if (!tbody) return;

    const filtro = textoBusqueda(document.getElementById('horarios-personal-search')?.value || state.elements.buscador?.value);
    const operarios = ordenarPorNombre(state.operariosData.filter(op =>
        textoBusqueda(op.nombre).includes(filtro) ||
        textoBusqueda(op.puesto).includes(filtro) ||
        textoBusqueda(op.dni).includes(filtro)
    ));

    if (operarios.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="hor-vacio">${filtro ? 'Ningún operario coincide con la búsqueda.' : 'Todavía no hay operarios cargados.'}</td></tr>`;
        if (footer) footer.textContent = '0 operarios.';
        return;
    }

    const activos = operarios.filter(op => op.activo !== false).length;
    if (footer) footer.textContent = `${operarios.length} operario(s), ${activos} activo(s).`;

    tbody.innerHTML = operarios.map(op => {
        const activo = op.activo !== false;
        const vacio = '<span class="text-muted">—</span>';
        return `
            <tr class="${activo ? '' : 'hor-inactivo'}">
                <td class="hor-celda-operario">
                    <div class="hor-operario">
                        <span class="hor-avatar">${escapeHtml(iniciales(op.nombre))}</span>
                        <div class="hor-operario-datos"><strong>${escapeHtml(op.nombre)}</strong>${op.telefono ? `<small>${escapeHtml(op.telefono)}</small>` : ''}</div>
                    </div>
                </td>
                <td data-label="DNI / Legajo">${escapeHtml(op.dni) || vacio}</td>
                <td data-label="Puesto">${escapeHtml(op.puesto) || vacio}</td>
                <td data-label="Estado" class="text-center">
                    <button type="button" class="hor-estado-operario ${activo ? 'activo' : ''}" title="Clic para cambiar" onclick="horariosToggleEstadoOperario('${op.id}')">${activo ? 'Activo' : 'Inactivo'}</button>
                </td>
                <td class="text-center text-nowrap hor-celda-acciones">
                    <button class="btn btn-sm btn-outline-info me-1 py-0 px-2" title="Ver reporte" aria-label="Ver reporte de ${escapeHtml(op.nombre)}" onclick="horariosVerReporteDeOperario('${op.id}')"><i class="bi bi-graph-up"></i></button>
                    <button class="btn btn-sm btn-outline-primary me-1 py-0 px-2" title="Editar" aria-label="Editar a ${escapeHtml(op.nombre)}" onclick="horariosAbrirModalOperario('${op.id}')"><i class="bi bi-pencil-fill"></i></button>
                    <button class="btn btn-sm btn-outline-danger py-0 px-2" title="Eliminar" aria-label="Eliminar a ${escapeHtml(op.nombre)}" onclick="horariosEliminarOperario('${op.id}')"><i class="bi bi-trash-fill"></i></button>
                </td>
            </tr>`;
    }).join('');
}
window.renderizarTablaPersonal = renderizarTablaPersonal;

window.horariosVerReporteDeOperario = function(operarioId) {
    state.horariosReporteOperarioId = operarioId;
    switchHorariosTab('reportes');
};

window.horariosAbrirModalOperario = function(operarioId = null) {
    const modalEl = document.getElementById('modalOperario');
    const form = document.getElementById('formOperario');
    const titulo = document.getElementById('modalOperarioTitle');
    if (!modalEl || !form) return;

    form.reset();
    const op = operarioId ? state.operariosData.find(o => o.id === operarioId) : null;
    const asignar = (id, valor) => { document.getElementById(id).value = valor; };

    asignar('operario-id', op?.id || '');
    asignar('operario-nombre', op?.nombre || '');
    asignar('operario-dni', op?.dni || '');
    asignar('operario-telefono', op?.telefono || '');
    asignar('operario-puesto', op?.puesto || '');
    asignar('operario-notas', op?.notas || '');
    document.getElementById('operario-activo').checked = op?.activo !== false;
    document.getElementById('operario-btn-guardar-otro').style.display = op ? 'none' : 'inline-block';
    titulo.innerHTML = op
        ? '<i class="bi bi-person-fill me-2"></i>Editar operario'
        : '<i class="bi bi-person-plus-fill me-2"></i>Nuevo operario';

    const puestos = [...new Set(state.operariosData.map(o => o.puesto).filter(Boolean))].sort();
    document.getElementById('operario-puestos-list').innerHTML = puestos.map(p => `<option value="${escapeHtml(p)}"></option>`).join('');

    modalEl.addEventListener('shown.bs.modal', () => document.getElementById('operario-nombre').focus(), { once: true });
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
};

window.horariosGuardarOperario = async function(agregarOtro = false) {
    if (guardandoOperario) return;

    const leer = id => document.getElementById(id).value.trim();
    const id = leer('operario-id');
    const nombre = leer('operario-nombre');
    const dni = leer('operario-dni');

    if (!nombre) {
        showAlert('El nombre del operario es obligatorio.', 'warning');
        document.getElementById('operario-nombre').focus();
        return;
    }
    const repetido = dni && state.operariosData.find(o => o.id !== id && String(o.dni || '').trim() === dni);
    if (repetido) {
        showAlert(`El DNI o legajo ${escapeHtml(dni)} ya está cargado para ${escapeHtml(repetido.nombre)}.`, 'warning');
        return;
    }

    const datos = {
        nombre,
        dni,
        telefono: leer('operario-telefono'),
        puesto: leer('operario-puesto'),
        activo: document.getElementById('operario-activo').checked,
        notas: leer('operario-notas'),
        actualizadoEn: ahora()
    };

    guardandoOperario = true;
    try {
        if (id) {
            await updateDoc(doc(getUserCollection('personal'), id), datos);
            showNotification(`Operario ${escapeHtml(nombre)} actualizado.`, 'success');
        } else {
            await addDoc(getUserCollection('personal'), { ...datos, creadoEn: ahora() });
            showNotification(`Operario ${escapeHtml(nombre)} agregado.`, 'success');
        }

        if (agregarOtro) {
            ['operario-nombre', 'operario-dni', 'operario-telefono', 'operario-notas'].forEach(campo => {
                document.getElementById(campo).value = '';
            });
            document.getElementById('operario-nombre').focus();
        } else {
            bootstrap.Modal.getInstance(document.getElementById('modalOperario'))?.hide();
        }
    } catch (e) {
        console.error('Error guardando operario:', e);
        showAlert('No se pudo guardar el operario.', 'danger');
    } finally {
        guardandoOperario = false;
    }
};

window.horariosToggleEstadoOperario = async function(id) {
    const op = state.operariosData.find(o => o.id === id);
    if (!op) return;
    const nuevoEstado = op.activo === false;
    try {
        await updateDoc(doc(getUserCollection('personal'), id), { activo: nuevoEstado });
        showNotification(`${escapeHtml(op.nombre)} ahora está ${nuevoEstado ? 'activo' : 'inactivo'}.`, 'info', 2000);
    } catch (e) {
        console.error('Error cambiando estado:', e);
        showAlert('No se pudo cambiar el estado del operario.', 'danger');
    }
};

window.horariosEliminarOperario = function(id) {
    const op = state.operariosData.find(o => o.id === id);
    if (!op) return;

    showConfirm(`¿Eliminar a <strong>${escapeHtml(op.nombre)}</strong> del personal?<br><small>Su historial sigue disponible en el reporte. Si solo dejó de trabajar, conviene marcarlo como Inactivo.</small>`, async ok => {
        if (!ok) return;
        try {
            await deleteDoc(doc(getUserCollection('personal'), id));
            showNotification(`Operario ${escapeHtml(op.nombre)} eliminado.`, 'info');
        } catch (e) {
            console.error('Error eliminando operario:', e);
            showAlert('No se pudo eliminar el operario.', 'danger');
        }
    });
};

// ══════════════════════════════════════════════════════════════════════════════
// MODAL: CARGAR O CORREGIR UN DÍA DESDE EL REPORTE
// ══════════════════════════════════════════════════════════════════════════════

function filaSalidaModal(s = {}) {
    const opciones = Object.entries(MOTIVOS_SALIDA)
        .map(([valor, label]) => `<option value="${valor}"${s.motivo === valor ? ' selected' : ''}>${label}</option>`).join('');
    return `
        <div class="hor-salida-fila">
            <label><small>Se fue</small><input type="time" class="form-control form-control-sm" data-campo="salida" value="${escapeHtml(s.salida)}" oninput="horariosCambioSalidasModal()"></label>
            <label><small>Volvió</small><input type="time" class="form-control form-control-sm" data-campo="reingreso" value="${escapeHtml(s.reingreso)}" oninput="horariosCambioSalidasModal()" title="Vacío si no volvió"></label>
            <label class="hor-salida-motivo"><small>Motivo</small><select class="form-select form-select-sm" data-campo="motivo"><option value="">Elegí…</option>${opciones}</select></label>
            <button type="button" class="btn btn-sm btn-outline-danger hor-salida-quitar" title="Quitar esta salida" aria-label="Quitar esta salida" onclick="this.closest('.hor-salida-fila').remove(); horariosCambioSalidasModal()"><i class="bi bi-x-lg"></i></button>
            <label class="hor-salida-nota"><small>Detalle</small><input type="text" class="form-control form-control-sm" data-campo="nota" value="${escapeHtml(s.nota)}" placeholder="Opcional"></label>
        </div>`;
}

function leerSalidasModal() {
    return [...document.querySelectorAll('#edit-asistencia-salidas .hor-salida-fila')]
        .map(fila => {
            const valor = campo => fila.querySelector(`[data-campo="${campo}"]`).value.trim();
            return { salida: valor('salida'), reingreso: valor('reingreso'), motivo: valor('motivo'), nota: valor('nota') };
        })
        .filter(s => s.salida || s.reingreso || s.nota);
}

function pintarSalidasModal(salidas) {
    const cont = document.getElementById('edit-asistencia-salidas');
    cont.innerHTML = salidas.length
        ? salidas.map(filaSalidaModal).join('')
        : '<p class="hor-salidas-vacio">No se fue antes ni salió durante la jornada.</p>';
}

window.horariosAgregarSalidaModal = function() {
    const cont = document.getElementById('edit-asistencia-salidas');
    cont.querySelector('.hor-salidas-vacio')?.remove();
    cont.insertAdjacentHTML('beforeend', filaSalidaModal());
    cont.lastElementChild.querySelector('[data-campo="salida"]').focus();
};

// Una salida sin reingreso cierra el día: la hora de salida pasa a ser esa, y vuelve a la del turno si después se carga el reingreso.
window.horariosCambioSalidasModal = function() {
    const inputSalida = document.getElementById('edit-asistencia-salida');
    const entrada = document.getElementById('edit-asistencia-entrada').value;
    const salidas = entrada ? ordenarSalidas(entrada, leerSalidasModal().filter(s => s.salida)) : [];
    if (!document.querySelector('#edit-asistencia-salidas .hor-salida-fila')) pintarSalidasModal([]);

    if (salidaEnCurso(salidas)) {
        inputSalida.value = salidas[salidas.length - 1].salida;
        inputSalida.dataset.porSalida = '1';
    } else if (inputSalida.dataset.porSalida) {
        inputSalida.value = inputSalida.dataset.programada || salidaTurnoDe(entrada, document.getElementById('edit-asistencia-fecha').value, turnoModal()) || '';
        delete inputSalida.dataset.porSalida;
    }
    recalcularHorasModal();
};

window.horariosCambioSalidaManualModal = function() {
    const inputSalida = document.getElementById('edit-asistencia-salida');
    // La hora del turno se conserva: cambiar la salida a mano es marcarla, no mover el turno.
    delete inputSalida.dataset.porSalida;
    recalcularHorasModal();
};

const turnoModal = () => document.getElementById('edit-asistencia-turno')?.value || '';

function leerDescansoModal() {
    const inicio = document.getElementById('edit-asistencia-descanso-inicio').value;
    const fin = document.getElementById('edit-asistencia-descanso-fin').value;
    return inicio ? [{ inicio, fin }] : [];
}

function recalcularHorasModal() {
    const entrada = document.getElementById('edit-asistencia-entrada').value;
    const salida = document.getElementById('edit-asistencia-salida').value;
    if (!entrada || !salida) return;
    const { normales, extras } = calcularHoras(entrada, salida, document.getElementById('edit-asistencia-fecha').value, turnoModal());
    const fuera = minutosFueraDe(entrada, leerSalidasModal().filter(s => s.salida && s.reingreso));
    const descanso = configHorario.descuentaDescanso ? minutosDescansoDe(entrada, leerDescansoModal()) : 0;
    document.getElementById('edit-asistencia-horas').value = horaReloj(Math.max(0, normales - (fuera + descanso) / 60));

    // Respeta un valor cargado a mano: solo pisa las extras si seguían siendo el cálculo automático anterior.
    const inputExtras = document.getElementById('edit-asistencia-extras');
    const actual = leerHoraReloj(inputExtras.value);
    if (actual === 0 || actual === parseCantidad(inputExtras.dataset.auto)) inputExtras.value = horaReloj(extras);
    inputExtras.dataset.auto = extras;
}

function completarModalAsistencia({ id, nombre, reg, fecha, permiteEliminar }) {
    const asignar = (campo, valor) => { document.getElementById(`edit-asistencia-${campo}`).value = valor; };
    asignar('id', id);
    document.getElementById('edit-asistencia-operario-nombre').textContent = nombre;
    asignar('fecha', fecha);
    asignar('estado', reg?.estado || 'presente');
    const selectTurno = document.getElementById('edit-asistencia-turno');
    selectTurno.innerHTML = configHorario.turnos.map(t => `<option value="${escapeHtml(t.nombre)}">${escapeHtml(t.nombre)} (${escapeHtml(t.entrada)})</option>`).join('');
    selectTurno.value = reg ? turnoDeRegistro(reg) : '';
    asignar('entrada', reg?.entrada || '');
    asignar('salida', reg?.salida || '');
    asignar('horas', horaReloj(reg?.horasTrabajadas));
    asignar('tarde', parseCantidad(reg?.minutosTarde));
    asignar('extras', horaReloj(reg?.horasExtras));
    asignar('obs', reg?.observaciones || reg?.motivo || '');
    const descanso = descansosDe(reg)[0];
    asignar('descanso-inicio', descanso?.inicio || '');
    asignar('descanso-fin', descanso?.fin || '');
    document.getElementById('edit-asistencia-extras').dataset.auto = reg?.entrada && reg?.salida ? calcularHoras(reg.entrada, reg.salida, reg.fecha, reg.turno).extras : 0;
    document.getElementById('edit-asistencia-btn-eliminar').style.visibility = permiteEliminar ? 'visible' : 'hidden';

    const salidas = reg?.entrada ? ordenarSalidas(reg.entrada, salidasDe(reg)) : [];
    const inputSalida = document.getElementById('edit-asistencia-salida');
    inputSalida.dataset.programada = reg?.entrada ? salidaProgramadaDe(reg) : '';
    if (salidaEnCurso(salidas)) inputSalida.dataset.porSalida = '1';
    else delete inputSalida.dataset.porSalida;
    pintarSalidasModal(salidas);

    window.horariosCambiarEstadoModal();
    bootstrap.Modal.getOrCreateInstance(document.getElementById('modalEditarAsistencia')).show();
}

window.horariosAbrirModalEditarAsistencia = function(asistenciaId) {
    const reg = state.asistenciaData.find(a => a.id === asistenciaId);
    if (!reg) return;
    asistenciaNueva = null;
    // Cómo estaba el registro al abrir la ventana: si cambia antes de guardar, no se pisa.
    versionEnEdicion = versionDe(reg);
    completarModalAsistencia({ id: asistenciaId, nombre: `${reg.operarioNombre || 'Operario'}${esTurnoAdicional(reg) ? ' · turno adicional' : ''}`, reg, fecha: reg.fecha || '', permiteEliminar: true });
};

// Cargar a mano un segundo turno en un día que ya trabajó (por ejemplo, cubrió el turno noche).
window.horariosAbrirTurnoAdicionalDia = function(operarioId, fecha) {
    const op = operariosParaReporte().find(o => o.id === operarioId);
    if (!op) return;
    if (state.asistenciaData.some(a => a.id === idAsistencia(fecha, operarioId, true))) {
        showAlert(`${escapeHtml(op.nombre)} ya tiene un turno adicional el ${formatearFechaCorta(fecha)}: editalo con su lápiz.`, 'warning');
        return;
    }
    asistenciaNueva = { operarioId: op.id, operarioNombre: op.nombre, operarioPuesto: op.puesto || '', turnoAdicional: true };
    versionEnEdicion = 'nuevo';
    completarModalAsistencia({ id: '', nombre: `${op.nombre} · turno adicional`, reg: null, fecha, permiteEliminar: false });
};

window.horariosAbrirModalNuevaAsistencia = function(fecha) {
    const op = operariosParaReporte().find(o => o.id === state.horariosReporteOperarioId);
    if (!op) return;
    asistenciaNueva = { operarioId: op.id, operarioNombre: op.nombre, operarioPuesto: op.puesto || '' };
    versionEnEdicion = 'nuevo';
    completarModalAsistencia({ id: '', nombre: op.nombre, reg: null, fecha, permiteEliminar: false });
};

// Al cambiar la hora de entrada se propone el turno; si no es el que corresponde, se elige en la lista.
window.horariosProcesarLlegadaModal = function(turnoElegido = false) {
    const entrada = document.getElementById('edit-asistencia-entrada').value;
    if (!turnoParaHora(entrada)) return;
    if (!turnoElegido) {
        const reg = state.asistenciaData.find(a => a.id === document.getElementById('edit-asistencia-id').value) || asistenciaNueva;
        const fecha = document.getElementById('edit-asistencia-fecha').value;
        const habitual = reg?.operarioId && !esTurnoAdicional(reg) ? turnoHabitualDe(reg.operarioId, fecha) : '';
        document.getElementById('edit-asistencia-turno').value = elegirTurnoDeEntrada(entrada, fecha, habitual).nombre;
    }
    const turno = turnoDeEntrada(entrada, turnoModal());
    // Si el turno elegido no es posible con esa hora, se muestra el que se va a usar.
    document.getElementById('edit-asistencia-turno').value = turno.nombre;

    document.getElementById('edit-asistencia-estado').value = turno.estado;
    window.horariosCambiarEstadoModal();
    document.getElementById('edit-asistencia-tarde').value = turno.minutosTarde;

    // Si la salida era la del turno (no se marcó a mano), sigue al turno nuevo cuando cambia la entrada.
    const salida = document.getElementById('edit-asistencia-salida');
    const salidaDelTurno = salidaTurnoDe(entrada, document.getElementById('edit-asistencia-fecha').value, turnoModal());
    if (!salida.value || (!salida.dataset.porSalida && salida.value === salida.dataset.programada)) {
        salida.value = salidaDelTurno;
    }
    salida.dataset.programada = salidaDelTurno;
    recalcularHorasModal();
};

window.horariosCambiarEstadoModal = function(porUsuario = false) {
    const estado = document.getElementById('edit-asistencia-estado').value;
    // Falta justificada y franco se cargan en su propia ventana (días, certificado, franco pago).
    if (porUsuario && ['falta_justificada', 'franco'].includes(estado)) {
        const id = document.getElementById('edit-asistencia-id').value;
        const reg = state.asistenciaData.find(a => a.id === id);
        const operarioId = reg?.operarioId || asistenciaNueva?.operarioId;
        const fecha = document.getElementById('edit-asistencia-fecha').value;
        if (operarioId && fecha && !esTurnoAdicional(reg)) {
            bootstrap.Modal.getInstance(document.getElementById('modalEditarAsistencia'))?.hide();
            const opciones = { reemplazar: reg && reg.fecha === fecha ? [reg.id] : [], motivo: reg?.observaciones || reg?.motivo || '' };
            if (estado === 'franco') window.horariosAbrirFranco(operarioId, fecha, opciones);
            else window.horariosAbrirFaltaJustificada(operarioId, fecha, opciones.motivo, opciones);
            return;
        }
    }
    const ausencia = esAusencia(estado);
    document.getElementById('edit-asistencia-turno').disabled = ausencia;
    ['entrada', 'salida', 'horas', 'tarde', 'extras'].forEach(campo => {
        const el = document.getElementById(`edit-asistencia-${campo}`);
        el.disabled = ausencia || (campo === 'tarde' && estado !== 'tarde');
        if (ausencia) el.value = ['entrada', 'salida'].includes(campo) ? '' : '0';
    });
    if (estado !== 'tarde') document.getElementById('edit-asistencia-tarde').value = '0';
    document.getElementById('edit-asistencia-salidas-grupo').style.display = ausencia ? 'none' : '';
    document.getElementById('edit-asistencia-descanso-grupo').style.display = ausencia ? 'none' : '';
};

window.horariosCalcularHorasModal = recalcularHorasModal;

window.horariosGuardarEdicionAsistencia = async function(comoAdicional = false) {
    const id = document.getElementById('edit-asistencia-id').value;
    const reg = state.asistenciaData.find(a => a.id === id);
    const base = reg || asistenciaNueva;
    if (!base) return;

    const leer = campo => document.getElementById(`edit-asistencia-${campo}`).value;
    const fecha = leer('fecha');
    const estado = leer('estado');
    const entrada = leer('entrada');
    const observaciones = leer('obs').trim();

    if (!fecha) {
        showAlert('La fecha es obligatoria.', 'warning');
        return;
    }
    if (esPresencia(estado) && !entrada) {
        showAlert('Cargá la hora de entrada.', 'warning');
        return;
    }
    if (esTurnoAdicional(reg) && !esPresencia(estado)) {
        showAlert('Un turno adicional no puede ser una ausencia. Si no lo hizo, eliminalo.', 'warning');
        return;
    }
    const salidas = esPresencia(estado) ? ordenarSalidas(entrada, leerSalidasModal()) : [];
    const errorSalidas = validarSalidas(entrada, salidas);
    if (errorSalidas) {
        showAlert(errorSalidas, 'warning');
        return;
    }
    const descansos = esPresencia(estado) ? leerDescansoModal() : [];
    if (descansos.length && descansos[0].fin) {
        const inicioRel = minutosDesdeEntrada(entrada, descansos[0].inicio);
        const finRel = minutosDesdeEntrada(entrada, descansos[0].fin);
        if (finRel <= inicioRel || finRel > LIMITE_JORNADA_MIN) {
            showAlert('El fin del descanso tiene que ser después de su inicio.', 'warning');
            return;
        }
    }
    const inputSalida = document.getElementById('edit-asistencia-salida');
    const programadaTurno = inputSalida.dataset.programada || salidaTurnoDe(entrada, fecha, turnoModal()) || '';
    const seFue = salidaEnCurso(salidas);
    // La salida cuenta como marcada si ya lo estaba o si se cargó una hora distinta a la del turno.
    const salidaMarcada = esPresencia(estado) && !seFue && inputSalida.value
        && (reg?.salidaMarcada || inputSalida.value !== programadaTurno) ? inputSalida.value : '';
    const salidaProgramada = seFue || salidaMarcada ? programadaTurno : inputSalida.value;

    const adicional = comoAdicional === true || esTurnoAdicional(reg) || !!asistenciaNueva?.turnoAdicional;
    const otrosDelDia = state.asistenciaData.filter(a => a.id !== id && a.operarioId === base.operarioId && a.fecha === fecha);
    if (fecha !== reg?.fecha && otrosDelDia.some(a => esTurnoAdicional(a) === adicional)) {
        const principal = otrosDelDia.find(a => !esTurnoAdicional(a));
        const yaTieneAdicional = otrosDelDia.some(esTurnoAdicional);
        // Ese día ya trabajó: lo que se carga puede ser un segundo turno (cubrió otro turno).
        if (!adicional && !yaTieneAdicional && esPresencia(estado) && principal && esPresencia(principal.estado)) {
            showConfirm(`${escapeHtml(base.operarioNombre || 'Este operario')} ya tiene registrado el ${formatearFechaCorta(fecha)} `
                + `(entrada ${escapeHtml(principal.entrada || '—')}). ¿Guardar esto como un <strong>turno adicional</strong> de ese día? `
                + 'Sus horas quedan como extras a aprobar y no cuenta como otro día trabajado.',
                () => window.horariosGuardarEdicionAsistencia(true));
            return;
        }
        showAlert(`Este operario ya tiene un registro${yaTieneAdicional && adicional ? ' y un turno adicional' : ''} el ${formatearFechaCorta(fecha)}. Editá ese día o elegí otra fecha.`, 'warning');
        return;
    }

    const datos = {
        fecha,
        estado,
        turno: esPresencia(estado) ? turnoDeEntrada(entrada, turnoModal())?.nombre || '' : '',
        entrada,
        salida: leer('salida'),
        // Un franco pago conserva sus horas (en esta ventana las horas de una ausencia se ven en 0).
        horasTrabajadas: estado === 'franco' && reg?.estado === 'franco' && reg.pago
            ? parseCantidad(reg.horasTrabajadas)
            : leerHoraReloj(leer('horas')),
        pago: estado === 'franco' && !!reg?.pago,
        automatica: false,
        minutosTarde: parseCantidad(leer('tarde')),
        minutosTolerancia: estado === 'tolerancia' ? turnoDeEntrada(entrada, turnoModal())?.minutosTolerancia || 0 : 0,
        horasExtras: leerHoraReloj(leer('extras')),
        salidas,
        descansos,
        salidaMarcada,
        salidaProgramada: salidas.length || salidaMarcada ? salidaProgramada : '',
        minutosFuera: minutosFueraDe(entrada, salidas),
        minutosDescanso: minutosDescansoDe(entrada, descansos),
        motivo: estado.includes('falta') ? observaciones : '',
        observaciones,
        actualizadoEn: ahora()
    };
    if (adicional) {
        // Turno adicional: todas sus horas son extras (a aprobar) y no cuenta como día trabajado aparte.
        // Se calculan con el horario cargado (entrada, salida, descanso), no sumando los campos de la ventana:
        // al editarlo de nuevo, "Horas norm." se recalcula sola y se contaría dos veces.
        const salidaCargada = leer('salida') || salidaProgramada;
        datos.horasExtras = recalcularJornada({
            entrada, fecha, turno: datos.turno, salidaProgramada: salidaCargada, salidas, descansos,
            salidaMarcada: seFue ? '' : salidaCargada, adicional: true
        }).horasExtras;
        datos.horasTrabajadas = 0;
        datos.estado = 'presente';
        datos.minutosTarde = 0;
        datos.minutosTolerancia = 0;
        datos.turnoAdicional = true;
    }
    // Extras cargadas o corregidas a mano por quien gestiona: quedan aprobadas por esa cantidad
    // (las de un turno adicional quedan para aprobar aparte).
    if (!adicional && datos.horasExtras > 0 && Math.abs(datos.horasExtras - parseCantidad(reg?.horasExtras)) >= 0.01 && puedeAprobarExtras()) {
        datos.extrasRevision = { estado: 'aprobada', horas: datos.horasExtras, por: state.usuario?.nombre || state.usuario?.usuario || '', en: ahora() };
    }

    try {
        const nuevoRef = doc(getUserCollection('asistencia'), idAsistencia(fecha, base.operarioId, adicional));
        // Lo que se ve en la ventana se cargó al abrirla: si desde entonces el registro cambió en la base
        // (llegó una marca, otra computadora lo editó), no se guarda encima.
        const versiones = [{ id: reg?.id || nuevoRef.id, version: reg ? versionEnEdicion : 'nuevo' }];
        if (reg && fecha !== reg.fecha) versiones.push({ id: nuevoRef.id, version: 'nuevo' });
        await verificarSinCambios(versiones);
        if (!reg) {
            await setDoc(nuevoRef, { ...asistenciaNueva, ...datos });
        } else if (fecha === reg.fecha) {
            await updateDoc(doc(getUserCollection('asistencia'), id), datos);
        } else {
            // Cada día de cada operario es un único documento: al cambiar la fecha se mueve el registro.
            const { id: _idAnterior, ...resto } = reg;
            const batch = writeBatch(state.db);
            batch.delete(doc(getUserCollection('asistencia'), id));
            batch.set(nuevoRef, { ...resto, ...datos });
            await batch.commit();
        }
        showNotification('Registro de asistencia guardado.', 'success');
        bootstrap.Modal.getInstance(document.getElementById('modalEditarAsistencia'))?.hide();
    } catch (e) {
        console.error('Error guardando asistencia:', e);
        if (e.paraMostrar) {
            // Se cierra para que, al volver a abrirlo, muestre el registro actualizado.
            bootstrap.Modal.getInstance(document.getElementById('modalEditarAsistencia'))?.hide();
            showAlert(`${escapeHtml(e.paraMostrar)} No se guardó lo que editaste.`, 'warning');
        } else {
            showAlert('No se pudo guardar la asistencia.', 'danger');
        }
    }
};
let versionEnEdicion = 'nuevo';

// Eliminar sin otra ventana encima: el primer toque arma el botón ("Tocá de nuevo para eliminar")
// y el segundo, dentro de unos segundos, borra. Si no se confirma, el botón vuelve a la normalidad.
const ESPERA_CONFIRMAR_ELIMINAR_MS = 4000;
let temporizadorEliminar = 0;

function desarmarBotonEliminar() {
    clearTimeout(temporizadorEliminar);
    const boton = document.getElementById('edit-asistencia-btn-eliminar');
    if (!boton) return;
    delete boton.dataset.armado;
    boton.classList.remove('btn-danger', 'hor-eliminar-armado');
    boton.classList.add('btn-outline-danger');
    boton.innerHTML = '<i class="bi bi-trash-fill me-1"></i>Eliminar Registro';
}
document.getElementById('modalEditarAsistencia')?.addEventListener('hidden.bs.modal', desarmarBotonEliminar);

window.horariosEliminarRegistroAsistencia = async function() {
    const id = document.getElementById('edit-asistencia-id').value;
    const boton = document.getElementById('edit-asistencia-btn-eliminar');
    if (!id || !boton) return;

    if (!boton.dataset.armado) {
        boton.dataset.armado = '1';
        boton.classList.remove('btn-outline-danger');
        boton.classList.add('btn-danger', 'hor-eliminar-armado');
        boton.innerHTML = '<i class="bi bi-exclamation-triangle-fill me-1"></i>Tocá de nuevo para eliminar';
        clearTimeout(temporizadorEliminar);
        temporizadorEliminar = setTimeout(desarmarBotonEliminar, ESPERA_CONFIRMAR_ELIMINAR_MS);
        return;
    }

    clearTimeout(temporizadorEliminar);
    boton.disabled = true;
    try {
        await eliminarAsistenciaConAdjuntos(id);
        showNotification('Registro de asistencia eliminado.', 'info');
        bootstrap.Modal.getInstance(document.getElementById('modalEditarAsistencia'))?.hide();
    } catch (e) {
        console.error('Error eliminando asistencia:', e);
        showAlert('No se pudo eliminar la asistencia.', 'danger');
    } finally {
        boton.disabled = false;
        desarmarBotonEliminar();
    }
};

// ══════════════════════════════════════════════════════════════════════════════
// CONFIGURACIÓN DE CONTROL HORARIO
// ══════════════════════════════════════════════════════════════════════════════

window.horariosActualizarSalidasConfig = function() {
    const jornada = parseCantidad(document.getElementById('cfg-jornada').value);
    configHorario.turnos.forEach((_, i) => {
        const entrada = document.getElementById(`cfg-turno-${i}`).value;
        document.getElementById(`cfg-salida-${i}`).textContent = entrada && jornada > 0
            ? `Sale ${desdeMinutos(aMinutos(entrada) + jornada * 60)}`
            : '';
    });
};

// No pisa lo que se esté escribiendo si llega una actualización mientras se edita.
export function renderizarConfigHorario() {
    window.horariosRenderizarFeriados();
    const form = document.getElementById('formConfigHorario');
    if (!form || form.contains(document.activeElement)) return;
    document.getElementById('cfg-sabado-hasta').value = configHorario.sabadoHasta || '';

    configHorario.turnos.forEach((turno, i) => {
        document.getElementById(`cfg-turno-${i}`).value = turno.entrada;
    });
    document.getElementById('cfg-jornada').value = configHorario.jornadaHs;
    document.getElementById('cfg-tolerancia').value = configHorario.toleranciaMin;
    document.getElementById('cfg-anticipo').value = configHorario.anticipoMin;
    document.getElementById('cfg-extras').value = configHorario.extrasFraccionMin;
    document.getElementById('cfg-descanso-desde').value = configHorario.descansoDesdeHs;
    document.getElementById('cfg-descuenta-descanso').checked = !!configHorario.descuentaDescanso;
    document.getElementById('cfg-descanso-max').value = configHorario.descansoMaxMin ?? 50;
    document.getElementById('cfg-autorizadores').value = autorizadoresSalida().join(', ');
    window.horariosMostrarAutorizadores();
    window.horariosActualizarSalidasConfig();
}

// Legajos escritos en el campo, separados por coma, espacio o punto y coma.
const leerLegajosAutorizadores = texto => [...new Set(String(texto || '').split(/[,;\s]+/).map(normalizarLegajo).filter(Boolean))];

// Muestra a quién corresponde cada legajo escrito, para no equivocarse de número.
window.horariosMostrarAutorizadores = function() {
    const destino = document.getElementById('cfg-autorizadores-nombres');
    if (!destino) return;
    const legajos = leerLegajosAutorizadores(document.getElementById('cfg-autorizadores')?.value);
    destino.innerHTML = legajos.map(legajo => {
        const op = buscarOperarioPorLegajo(legajo);
        return op
            ? `<span class="badge text-bg-success me-1">${escapeHtml(legajo)}: ${escapeHtml(op.nombre)}</span>`
            : `<span class="badge text-bg-warning me-1">${escapeHtml(legajo)}: no está en Personal</span>`;
    }).join('');
};

window.horariosGuardarConfig = async function() {
    const turnos = configHorario.turnos.map((turno, i) => ({
        nombre: turno.nombre,
        entrada: document.getElementById(`cfg-turno-${i}`).value
    }));
    if (new Set(turnos.map(t => t.entrada)).size !== turnos.length) {
        showAlert('Cada turno tiene que entrar a una hora distinta.', 'warning');
        return;
    }

    try {
        await setDoc(doc(getUserCollection('configuracion'), 'controlHorario'), {
            turnos,
            jornadaHs: parseCantidad(document.getElementById('cfg-jornada').value),
            toleranciaMin: parseCantidad(document.getElementById('cfg-tolerancia').value),
            anticipoMin: parseCantidad(document.getElementById('cfg-anticipo').value),
            extrasFraccionMin: parseCantidad(document.getElementById('cfg-extras').value),
            descansoDesdeHs: parseCantidad(document.getElementById('cfg-descanso-desde').value),
            descuentaDescanso: document.getElementById('cfg-descuenta-descanso').checked,
            descansoMaxMin: parseCantidad(document.getElementById('cfg-descanso-max').value),
            sabadoHasta: document.getElementById('cfg-sabado-hasta').value || '',
            autorizadoresSalida: leerLegajosAutorizadores(document.getElementById('cfg-autorizadores').value),
            // Los feriados se editan aparte: se conservan tal como están.
            feriados: Array.isArray(configHorario.feriados) ? configHorario.feriados : null,
            actualizadoEn: ahora()
        });
        showNotification('Configuración de Control Horario guardada.', 'success');
    } catch (e) {
        console.error('Error guardando configuración:', e);
        showAlert('No se pudo guardar la configuración.', 'danger');
    }
};

// ---- Feriados (Configuración → Control Horario) ----
// Se guardan al instante, solo el campo feriados del documento de configuración.
async function guardarFeriados(lista) {
    const ordenada = [...lista].sort((a, b) => a.fecha.localeCompare(b.fecha));
    await setDoc(doc(getUserCollection('configuracion'), 'controlHorario'), { feriados: ordenada, actualizadoEn: ahora() }, { merge: true });
}

window.horariosRenderizarFeriados = function() {
    const lista = document.getElementById('cfg-feriados-lista');
    const selector = document.getElementById('cfg-feriados-anio');
    if (!lista || !selector) return;
    const feriados = feriadosVigentes();
    const anioActual = String(ahora().getFullYear());
    const anios = [...new Set([anioActual, ...feriados.map(f => f.fecha.slice(0, 4))])].sort();
    const elegido = selector.value && anios.includes(selector.value) ? selector.value : anioActual;
    selector.innerHTML = anios.map(a => `<option value="${a}"${a === elegido ? ' selected' : ''}>${a}</option>`).join('');

    const delAnio = feriados.filter(f => f.fecha.startsWith(elegido));
    const diasSemana = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    lista.innerHTML = delAnio.length
        ? delAnio.map(f => {
            const d = parsearFecha(f.fecha);
            return `<li>
                <span class="cfg-feriado-fecha">${diasSemana[d.getDay()]} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}</span>
                <span class="cfg-feriado-nombre">${escapeHtml(f.nombre)}</span>
                <button type="button" class="btn btn-sm btn-outline-danger py-0 px-2" title="Quitar feriado" aria-label="Quitar ${escapeHtml(f.nombre)}" onclick="horariosQuitarFeriado('${f.fecha}')"><i class="bi bi-x-lg"></i></button>
            </li>`;
        }).join('')
        : `<li class="cfg-feriados-vacio">No hay feriados cargados para ${elegido}.</li>`;
};

window.horariosAgregarFeriado = async function() {
    const fecha = document.getElementById('cfg-feriado-fecha').value;
    const nombre = document.getElementById('cfg-feriado-nombre').value.trim();
    if (!fecha || !nombre) {
        showAlert('Completá la fecha y el nombre del feriado.', 'warning');
        return;
    }
    const actuales = feriadosVigentes().filter(f => f.fecha !== fecha);
    try {
        await guardarFeriados([...actuales, { fecha, nombre }]);
        document.getElementById('cfg-feriado-fecha').value = '';
        document.getElementById('cfg-feriado-nombre').value = '';
        document.getElementById('cfg-feriados-anio').value = fecha.slice(0, 4);
        showNotification(`Feriado agregado: ${escapeHtml(nombre)} (${formatearFechaCorta(fecha)}).`, 'success');
    } catch (e) {
        console.error('Error guardando feriado:', e);
        showAlert('No se pudo guardar el feriado.', 'danger');
    }
};

window.horariosQuitarFeriado = async function(fecha) {
    const feriado = feriadoDe(fecha);
    try {
        await guardarFeriados(feriadosVigentes().filter(f => f.fecha !== fecha));
        showNotification(`Feriado quitado: ${escapeHtml(feriado?.nombre || fecha)}.`, 'info');
    } catch (e) {
        console.error('Error quitando feriado:', e);
        showAlert('No se pudo quitar el feriado.', 'danger');
    }
};

window.horariosRestaurarFeriados = function() {
    showConfirm('¿Volver a la lista de feriados nacionales?<br><small>Se pierden los feriados que agregaste o quitaste a mano.</small>', async ok => {
        if (!ok) return;
        try {
            await guardarFeriados(FERIADOS_NACIONALES);
            showNotification('Se restauraron los feriados nacionales.', 'success');
        } catch (e) {
            console.error('Error restaurando feriados:', e);
            showAlert('No se pudieron restaurar los feriados.', 'danger');
        }
    });
};
