// js/etiquetas-campos.js — Qué campos de la etiqueta completa sola la web de carga de producción.
// Se reconocen por la clave del campo o por su nombre (sin importar mayúsculas ni acentos).
// Los demás campos de texto los escribe el operario al iniciar el trabajo (y los puede cambiar al imprimir).
import { esLote } from './etiquetas-motor.js';

const normal = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "Mauro Sosa" → "MS" (la primera letra de cada palabra, en mayúscula y sin acentos)
export const iniciales = nombre => String(nombre || '').trim().split(/\s+/).filter(Boolean)
    .map(p => p[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()).join('');
const num = n => (n === undefined || n === null || n === '') ? '' : String(n).replace('.', ',');

export const ORIGENES = {
    cliente:  { corto: 'CLIENTE', ayuda: 'Lo escribe el operario al iniciar el trabajo (obligatorio).', desde: t => t.cliente || '' },
    codigo:   { corto: 'AUTO', ayuda: 'Se completa solo con el código del trabajo.', desde: t => t.codigo || '' },
    medida:   { corto: 'AUTO', ayuda: 'Se completa solo con la medida del trabajo: ancho x largo.', desde: t => (t.ancho && t.largo) ? `${num(t.ancho)}x${num(t.largo)}` : (t.medida || '') },
    ancho:    { corto: 'AUTO', ayuda: 'Se completa solo con el ancho del trabajo.', desde: t => num(t.ancho) },
    largo:    { corto: 'AUTO', ayuda: 'Se completa solo con el largo del trabajo.', desde: t => num(t.largo) },
    espesor:  { corto: 'AUTO', ayuda: 'Se completa solo con el espesor del trabajo.', desde: t => num(t.espesor) },
    operario: { corto: 'AUTO', ayuda: 'Se completa solo con las iniciales del operario que abrió el trabajo (Mauro Sosa → MS).', desde: t => iniciales(t.operario) },
    maquina:  { corto: 'AUTO', ayuda: 'Se completa solo con la máquina del trabajo.', desde: t => t.maquina || '' },
    fecha:    { corto: 'AUTO', ayuda: 'Se completa sola con la fecha del día en que se imprime.', desde: () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; } },
};
const LOTE = { corto: 'AUTO', ayuda: 'Lote automático: fecha, turno y hora del momento en que se imprime.', desde: () => '' };

// Devuelve el origen del campo ({ clave, corto, ayuda, desde }) o null si lo escribe el operario.
export function origenDeCampo(clave, el) {
    if (!el || el.type === 'static' || el.type === 'line_h' || el.type === 'line_v' || el.type === 'box') return null;
    if (esLote(clave, el)) return { clave: 'lote', ...LOTE };
    for (const nombre of [normal(clave), normal(el.label)]) {
        if (ORIGENES[nombre]) return { clave: nombre, ...ORIGENES[nombre] };
    }
    return null;
}
