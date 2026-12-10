// js/etiquetas-motor.js — Motor de etiquetas (el mismo del Proyecto Etiquetas / PE).
//
// Lo usan el editor de etiquetas del sistema (etiquetas-diseno.html) y la web de carga (produccion.html):
//  · dibujarEtiqueta: vista previa en un canvas (512 × 256 puntos = 64 × 32 mm a 203 dpi).
//  · comandosTSPL: los comandos nativos que entiende la 4BARCODE 4B-2054TC.
//  · crearImpresora: conexión con QZ Tray. La FIRMA de cada impresión la hace el servidor local del PE
//    (PE/servidor.js, http://localhost:3731) con la llave privada que queda en el disco de esa PC:
//    la llave nunca está en esta página ni en internet. Como el certificado es el mismo que ya instaló
//    instalar-cert-admin.bat, QZ Tray imprime en silencio (el "Recordar" de la primera vez sigue valiendo).
//
// La plantilla ({ clave: elemento }) se guarda en el sistema: configuracion/etiquetas.

export const ANCHO = 512;
export const ALTO = 256;
export const IMPRESORA_POR_DEFECTO = '4BARCODE 4B-2054TC';
export const URL_FIRMA = 'http://localhost:3731';

export const PLANTILLA_POR_DEFECTO = {
    cliente:  { type: 'text', label: 'Cliente',  color: '#3b82f6', x: 16,  y: 18,  fs: 24, bold: true, align: 'left',   autoFit: false, border: false, borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'Nombre del cliente' },
    codigo:   { type: 'text', label: 'Código',   color: '#f59e0b', x: 496, y: 18,  fs: 20, bold: true, align: 'right',  autoFit: false, border: true,  borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'ej. 123456' },
    medida:   { type: 'text', label: 'Medida',   color: '#a855f7', x: 256, y: 118, fs: 86, bold: true, align: 'center', autoFit: true,  border: false, borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'ej. 30x40' },
    unidades: { type: 'text', label: 'Unidades', color: '#22c55e', x: 256, y: 208, fs: 28, bold: true, align: 'center', autoFit: false, border: false, borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'ej. 500', suffix: ' U', isNumeric: true },
};

export const PERFILES_POR_DEFECTO = {
    estandar: { name: 'Estándar INDUPAK (64x32 mm)', tpl: structuredClone(PLANTILLA_POR_DEFECTO) },
    bulto: {
        name: 'Bulto Grande / Despacho',
        tpl: {
            cliente:  { type: 'text', label: 'Cliente',  color: '#3b82f6', x: 16,  y: 18,  fs: 28, bold: true, align: 'left',   autoFit: false, border: false, borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'Nombre del cliente' },
            codigo:   { type: 'text', label: 'Código',   color: '#f59e0b', x: 496, y: 18,  fs: 22, bold: true, align: 'right',  autoFit: false, border: true,  borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'ej. 123456' },
            medida:   { type: 'text', label: 'Medida',   color: '#a855f7', x: 256, y: 116, fs: 84, bold: true, align: 'center', autoFit: true,  border: false, borderWidth: 2, bg: true,  textColor: '#fff', visible: true, placeholder: 'ej. 30x40' },
            unidades: { type: 'text', label: 'Unidades', color: '#22c55e', x: 256, y: 206, fs: 32, bold: true, align: 'center', autoFit: false, border: false, borderWidth: 2, bg: false, textColor: '#000', visible: true, placeholder: 'ej. 500', suffix: ' U', isNumeric: true },
        },
    },
};

// ---------- Helpers (iguales al PE) ----------
// Normaliza el texto sustituyendo símbolos extraños y FORZANDO MAYÚSCULAS.
export function sanitizeText(str) {
    if (!str) return '';
    return String(str).replace(/[×✕✖]/g, 'x').toUpperCase();
}
// Miles con punto (1000 -> 1.000).
export function formatMiles(val) {
    if (val === undefined || val === null) return '';
    const str = String(val).trim().toUpperCase();
    if (!str) return '';
    if (/^\d+$/.test(str)) return Number(str).toLocaleString('es-AR');
    return str.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
// Lote: L + AA + MM + DD + "-" + turno (1 mañana 6-14, 2 tarde 14-22, 3 noche) + HH. Ej: L260903-109.
export function generarLoteAuto(fecha = new Date()) {
    const hora = fecha.getHours();
    const turno = hora >= 6 && hora < 14 ? '1' : hora >= 14 && hora < 22 ? '2' : '3';
    const dos = n => String(n).padStart(2, '0');
    return ('L' + String(fecha.getFullYear()).slice(-2) + dos(fecha.getMonth() + 1) + dos(fecha.getDate()) + '-' + turno + dos(hora)).toUpperCase();
}
export const esLote = (clave, el) => !!el.isLoteAuto || clave.includes('lote');
export const esForma = el => el.type === 'line_h' || el.type === 'line_v' || el.type === 'box';

export function normalizarPlantilla(t) {
    if (!t) return t;
    for (const [k, el] of Object.entries(t)) {
        if (!el.type) el.type = (k.startsWith('line_h') || k === 'linea_1') ? 'line_h' : (k.startsWith('line_v') ? 'line_v' : (k.startsWith('box') ? 'box' : 'text'));
        if (!el.label) el.label = k.charAt(0).toUpperCase() + k.slice(1);
        if (!el.color) el.color = (PLANTILLA_POR_DEFECTO[k] && PLANTILLA_POR_DEFECTO[k].color) || '#ec4899';
        if (el.textColor === undefined) el.textColor = '#000';
        if (el.visible === undefined) el.visible = true;
        if (el.border === undefined) el.border = (k === 'codigo');
        if (el.borderWidth === undefined) el.borderWidth = 2;
        if (k === 'unidades') {
            if (el.suffix === undefined) el.suffix = ' U';
            el.isNumeric = true;
        }
        if (el.type === 'line_h' && el.w === undefined) el.w = 480;
        if (el.type === 'line_v' && el.h === undefined) el.h = 220;
        if (el.type === 'box' && (el.w === undefined || el.h === undefined)) { el.w = 120; el.h = 50; }
        if (esForma(el) && el.thickness === undefined) el.thickness = 2;
    }
    return t;
}

// Campos que el operario tiene que completar (los de texto visibles; no los fijos, líneas ni lote).
export function camposEditables(tpl) {
    return Object.entries(tpl || {})
        .filter(([k, el]) => el.visible !== false && !esForma(el) && el.type !== 'static' && !esLote(k, el))
        .map(([clave, el]) => ({ clave, el }));
}

// Valores completos para imprimir: los cargados + lote automático + textos fijos.
export function valoresParaImprimir(tpl, valores, fecha = new Date()) {
    const res = {};
    for (const [k, el] of Object.entries(tpl)) {
        if (esForma(el)) continue;
        if (el.type === 'static') res[k] = sanitizeText(el.fixedText || el.label || '');
        else if (esLote(k, el)) res[k] = generarLoteAuto(fecha);
        else res[k] = sanitizeText(String(valores?.[k] ?? '').trim());
    }
    return res;
}

// ---------- Dibujo (vista previa y modo "pixel") ----------
export function dibujarEtiqueta(canvas, tpl, fData) {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, ANCHO, ALTO);
    for (const [key, el] of Object.entries(tpl)) {
        if (el.visible === false) continue;
        if (el.type === 'line_h') {
            ctx.strokeStyle = el.textColor || '#000'; ctx.lineWidth = el.thickness || 2;
            ctx.beginPath(); ctx.moveTo(el.x, el.y); ctx.lineTo(el.x + (el.w || 480), el.y); ctx.stroke();
            continue;
        }
        if (el.type === 'line_v') {
            ctx.strokeStyle = el.textColor || '#000'; ctx.lineWidth = el.thickness || 2;
            ctx.beginPath(); ctx.moveTo(el.x, el.y); ctx.lineTo(el.x, el.y + (el.h || 220)); ctx.stroke();
            continue;
        }
        if (el.type === 'box') {
            if (el.bg) { ctx.fillStyle = '#000'; ctx.fillRect(el.x, el.y, el.w || 120, el.h || 50); }
            else { ctx.strokeStyle = el.textColor || '#000'; ctx.lineWidth = el.thickness || 2; ctx.strokeRect(el.x, el.y, el.w || 120, el.h || 50); }
            continue;
        }
        const rawVal = el.type === 'static' ? (el.fixedText || el.label || '') : (fData[key] || '');
        if (!rawVal && el.type !== 'static') continue;
        let val = sanitizeText(rawVal);
        if (el.isNumeric || key === 'unidades') val = formatMiles(val);
        const displayText = sanitizeText((el.prefix || '') + val + (el.suffix || ''));
        let fs = el.fs || 20;
        ctx.font = (el.bold ? 'bold ' : '') + fs + 'px Arial,sans-serif';
        if (el.autoFit && displayText) {
            while (ctx.measureText(displayText).width > ANCHO - 36 && fs > 16) {
                fs -= 3;
                ctx.font = (el.bold ? 'bold ' : '') + fs + 'px Arial,sans-serif';
            }
        }
        const tw = ctx.measureText(displayText).width;
        const th = fs * 1.08;
        const pad = 6;
        const bx = el.align === 'left' ? el.x - pad : el.align === 'center' ? el.x - tw / 2 - pad : el.x - tw - pad;
        const by = el.y - th / 2 - pad;
        if (el.bg) { ctx.fillStyle = '#000'; ctx.fillRect(bx, by, tw + pad * 2, th + pad * 2); }
        if (el.border) { ctx.strokeStyle = el.textColor || '#000'; ctx.lineWidth = el.borderWidth || 2; ctx.strokeRect(bx, by, tw + pad * 2, th + pad * 2); }
        ctx.fillStyle = el.bg ? (el.textColor || '#fff') : (el.textColor || '#000');
        ctx.textAlign = el.align || 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(displayText, el.x, el.y);
    }
}

// ---------- Comandos TSPL (modo nativo, el más rápido) ----------
export function comandosTSPL(fData, t, numCopias, calibYMm = 0) {
    const cmds = ['SIZE 64 mm, 32 mm', 'GAP 3 mm, 0 mm', 'DIRECTION 1', 'CLS'];
    const yShift = calibYMm * 8;
    for (const [key, el] of Object.entries(t)) {
        if (el.visible === false) continue;
        const targetY = Math.max(0, Math.min(256, el.y + yShift));
        if (el.type === 'line_h') {
            const w = el.w || 480, th = el.thickness || 2;
            cmds.push('BOX ' + el.x + ',' + targetY + ',' + (el.x + w) + ',' + (targetY + th) + ',' + th);
            continue;
        }
        if (el.type === 'line_v') {
            const h = el.h || 220, th = el.thickness || 2;
            cmds.push('BOX ' + el.x + ',' + targetY + ',' + (el.x + th) + ',' + (targetY + h) + ',' + th);
            continue;
        }
        if (el.type === 'box') {
            const w = el.w || 120, h = el.h || 50, th = el.thickness || 2;
            cmds.push('BOX ' + el.x + ',' + targetY + ',' + (el.x + w) + ',' + (targetY + h) + ',' + th);
            continue;
        }
        const rawVal = el.type === 'static' ? (el.fixedText || el.label || '') : (fData[key] || '');
        if (!rawVal && el.type !== 'static') continue;
        let val = sanitizeText(rawVal).replace(/"/g, '');
        if (el.isNumeric || key === 'unidades') val = formatMiles(val);
        const displayText = sanitizeText((el.prefix || '') + val + (el.suffix || '')).replace(/"/g, '');
        if (el.border) {
            const bw = el.borderWidth || 2;
            const estWidth = displayText.length * ((el.fs || 20) * 0.58) + 16;
            const bX = el.align === 'left' ? el.x - 4 : el.align === 'center' ? el.x - estWidth / 2 : el.x - estWidth;
            cmds.push('BOX ' + Math.max(0, Math.round(bX)) + ',' + Math.max(0, targetY - 14) + ',' + Math.min(512, Math.round(bX + estWidth)) + ',' + Math.min(256, targetY + (el.fs || 20) + 4) + ',' + bw);
        }
        if (el.fs >= 60) cmds.push('TEXT ' + (el.x - 140) + ',' + Math.max(0, targetY - 30) + ',"4",0,2,2,"' + displayText + '"');
        else if (el.fs >= 26) cmds.push('TEXT ' + (el.x - 60) + ',' + Math.max(0, targetY - 12) + ',"3",0,1,1,"' + displayText + '"');
        else cmds.push('TEXT ' + Math.max(10, el.x - 100) + ',' + Math.max(0, targetY - 6) + ',"2",0,1,1,"' + displayText + '"');
    }
    cmds.push('PRINT ' + numCopias + ',1\n');
    return cmds.join('\n');
}

// ---------- Impresora (QZ Tray + firma local) ----------
// Necesita la librería qz-tray.js cargada (window.qz). Estados: 'sin-qz' | 'sin-firma' | 'conectando' | 'lista' | 'error'.
export function crearImpresora({ urlFirma = URL_FIRMA, alCambiarEstado = () => {} } = {}) {
    let estado = 'conectando', detalle = '';
    let configurado = false;
    const fijar = (e, d = '') => { estado = e; detalle = d; alCambiarEstado(e, d); };
    const qz = () => window.qz;

    function configurar() {
        if (configurado || !qz()) return;
        configurado = true;
        // Certificado y firma: los da el servidor local del PE (la llave privada no sale de esa PC).
        qz().security.setCertificatePromise((resolve, reject) => {
            fetch(urlFirma + '/qz/certificado', { cache: 'no-store' })
                .then(r => r.ok ? r.text() : Promise.reject(new Error('El servidor de etiquetas no dio el certificado')))
                .then(resolve, reject);
        });
        qz().security.setSignatureAlgorithm('SHA512');
        qz().security.setSignaturePromise(async toSign => {
            const r = await fetch(urlFirma + '/qz/firmar', { method: 'POST', body: toSign, headers: { 'Content-Type': 'text/plain' } });
            if (!r.ok) throw new Error('El servidor de etiquetas no firmó (' + r.status + ')');
            return r.text();
        });
    }

    async function servidorFirmaActivo() {
        try {
            const r = await fetch(urlFirma + '/qz/estado', { cache: 'no-store' });
            return r.ok;
        } catch { return false; }
    }

    async function conectar() {
        if (!qz()) { fijar('sin-qz', 'No se cargó la librería de QZ Tray.'); return false; }
        configurar();
        if (qz().websocket.isActive()) { fijar('lista'); return true; }
        fijar('conectando');
        if (!(await servidorFirmaActivo())) {
            fijar('sin-firma', 'No responde el servidor de etiquetas de esta PC (abrí "Abrir Etiquetas.bat").');
            return false;
        }
        try {
            await qz().websocket.connect({ retries: 2, delay: 1 });
            fijar('lista');
            return true;
        } catch (err) {
            const msg = err ? (err.message || String(err)) : '';
            fijar('sin-qz', msg.includes('Unable to establish') ? 'QZ Tray no responde. ¿Está abierto el programa QZ Tray?' : 'QZ Tray: ' + msg);
            return false;
        }
    }

    async function elegirImpresora(nombre) {
        const lista = await qz().printers.find();
        if (nombre && lista.includes(nombre)) return nombre;
        return lista.find(p => /4barcode|2054|tsc|zebra|thermal|pos/i.test(p)) || nombre || lista[0];
    }

    // Imprime `copias` etiquetas iguales. impresion = { modo: 'tspl'|'pixel', calibYMm, impresora }.
    async function imprimir({ tpl, valores, copias = 1, impresion = {} }) {
        if (!(await conectar())) throw new Error(detalle || 'La impresora no está lista.');
        const nombre = await elegirImpresora(impresion.impresora || IMPRESORA_POR_DEFECTO);
        const config = qz().configs.create(nombre);
        const n = Math.max(1, Math.min(500, Math.round(copias) || 1));
        const pixel = async () => {
            const canvas = document.createElement('canvas');
            canvas.width = ANCHO; canvas.height = ALTO;
            dibujarEtiqueta(canvas, tpl, valores);
            const b64 = canvas.toDataURL('image/png').split(',')[1];
            await qz().print(config, Array.from({ length: n }, () => ({ type: 'pixel', format: 'image', flavor: 'base64', data: b64 })));
        };
        if ((impresion.modo || 'tspl') === 'tspl') {
            try {
                await qz().print(config, [{ type: 'raw', format: 'command', flavor: 'plain', data: comandosTSPL(valores, tpl, n, impresion.calibYMm || 0) }]);
            } catch (e) {
                console.warn('TSPL falló, se imprime como imagen:', e);
                await pixel();
            }
        } else await pixel();
        fijar('lista');
        return { impresora: nombre, copias: n };
    }

    async function listarImpresoras() {
        if (!(await conectar())) return [];
        return qz().printers.find();
    }

    return { conectar, imprimir, listarImpresoras, get estado() { return estado; }, get detalle() { return detalle; } };
}
