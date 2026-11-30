// Certificados y comprobantes adjuntos a un día de asistencia (por ejemplo, el certificado médico de una falta).
//
// Los archivos se guardan dentro de Firestore, sin Firebase Storage, para no depender del plan pago:
// - El registro de asistencia guarda solo la lista: adjuntos: [{ id, nombre, tipo, tamano, partes, subidoPor, subidoEn }]
//   o, para un link, { link, nombre, subidoPor, subidoEn }.
// - El contenido va en la colección "adjuntos", partido en documentos "<id>_<n>" de menos de 1 MB cada uno,
//   y se descarga solo al tocar Ver o Descargar (la planilla y los reportes no lo leen).
// Las fotos se achican antes de subirlas. Solo los ven y los suben quienes gestionan el horario (ver firestore.rules).
import { state } from './state.js';
import { getUserCollection, doc, getDoc, writeBatch } from './firebase.js';
import { showNotification, showAlert, showConfirm } from './ui.js';

const MAXIMO_BYTES = 5 * 1024 * 1024;
const CARACTERES_POR_PARTE = 900_000;   // ~675 KB del archivo por documento (el límite de Firestore es 1 MB)
const LADO_MAXIMO_FOTO = 1800;
const TIPOS_ACEPTADOS = 'application/pdf,image/*';

const escapar = texto => String(texto ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const registroPorId = id => state.asistenciaData?.find(r => r.id === id);
const listaDe = reg => Array.isArray(reg?.adjuntos) ? reg.adjuntos : [];

function tamanoTexto(bytes) {
    if (!bytes) return '';
    return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

function iconoDe(adj) {
    if (adj.link) return 'bi-link-45deg';
    if (adj.tipo === 'application/pdf') return 'bi-file-earmark-pdf-fill';
    if (String(adj.tipo).startsWith('image/')) return 'bi-file-earmark-image-fill';
    return 'bi-file-earmark-fill';
}

function linkSeguro(texto) {
    try {
        const url = new URL(String(texto).trim());
        return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

// ---- Lo que se ve en el detalle por día ----

// Accesos directos a los adjuntos del día, para la columna de observaciones.
export function htmlAdjuntos(reg) {
    const lista = listaDe(reg);
    if (!lista.length) return '';
    return `<div class="hor-adjuntos-fila">${lista.map((adj, i) => adj.link
        ? `<a class="hor-adjunto" href="${escapar(linkSeguro(adj.link))}" target="_blank" rel="noopener noreferrer" title="Abrir el link">
               <i class="bi ${iconoDe(adj)}"></i>${escapar(adj.nombre || 'Link')}</a>`
        : `<button type="button" class="hor-adjunto" title="Ver ${escapar(adj.nombre)}" onclick="adjuntosVer('${reg.id}', ${i})">
               <i class="bi ${iconoDe(adj)}"></i>${escapar(adj.nombre)}</button>`).join('')}</div>`;
}

// Botón del clip, al lado del lápiz. Muestra cuántos adjuntos tiene el día.
export function botonAdjuntos(reg) {
    const cantidad = listaDe(reg).length;
    return `<button class="btn btn-sm btn-outline-secondary py-0 px-2 hor-boton-adjuntos" title="Certificados y comprobantes"
            aria-label="Certificados y comprobantes del día" onclick="adjuntosAbrir('${reg.id}')">
            <i class="bi bi-paperclip" style="font-size:0.8rem;"></i>${cantidad ? `<span class="hor-adjuntos-cantidad">${cantidad}</span>` : ''}
        </button>`;
}

// ---- Ventana para ver, subir y quitar ----

function modal() {
    let el = document.getElementById('modalAdjuntos');
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal fade';
    el.id = 'modalAdjuntos';
    el.tabIndex = -1;
    el.setAttribute('aria-labelledby', 'modalAdjuntosTitulo');
    el.innerHTML = `
        <div class="modal-dialog modal-dialog-centered">
            <div class="modal-content">
                <div class="modal-header">
                    <h5 class="modal-title" id="modalAdjuntosTitulo"><i class="bi bi-paperclip me-2"></i>Certificados y comprobantes</h5>
                    <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Cerrar"></button>
                </div>
                <div class="modal-body">
                    <p class="text-muted small mb-2" id="adjuntos-subtitulo"></p>
                    <ul class="list-group mb-3" id="adjuntos-lista"></ul>

                    <label class="form-label fw-semibold mb-1" for="adjuntos-archivo">Subir archivo</label>
                    <input type="file" class="form-control" id="adjuntos-archivo" accept="${TIPOS_ACEPTADOS}">
                    <div class="form-text mb-3">PDF o foto, hasta 5 MB. Las fotos se achican solas para ocupar menos.</div>

                    <label class="form-label fw-semibold mb-1" for="adjuntos-link">…o pegar un link</label>
                    <input type="url" class="form-control mb-2" id="adjuntos-link" placeholder="https://drive.google.com/…">

                    <label class="form-label mb-1 small" for="adjuntos-nombre">Descripción (opcional)</label>
                    <input type="text" class="form-control" id="adjuntos-nombre" maxlength="80" placeholder="Ej.: Certificado médico, 2 días de reposo">

                    <div class="form-check mt-3" id="adjuntos-a-todos-grupo" style="display:none;">
                        <input class="form-check-input" type="checkbox" id="adjuntos-a-todos" checked>
                        <label class="form-check-label" for="adjuntos-a-todos" id="adjuntos-a-todos-texto"></label>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cerrar</button>
                    <button type="button" class="btn btn-primary" id="adjuntos-guardar" onclick="adjuntosGuardar()">
                        <i class="bi bi-cloud-arrow-up me-1"></i>Adjuntar
                    </button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(el);
    return el;
}

let asistenciaAbierta = null;

function renderizarLista() {
    const reg = registroPorId(asistenciaAbierta);
    const ul = document.getElementById('adjuntos-lista');
    if (!ul) return;
    const lista = listaDe(reg);
    ul.innerHTML = lista.length ? lista.map((adj, i) => `
        <li class="list-group-item d-flex align-items-center gap-2">
            <i class="bi ${iconoDe(adj)} fs-5 text-primary"></i>
            <div class="flex-grow-1 text-truncate">
                <div class="text-truncate">${escapar(adj.nombre || adj.link)}</div>
                <small class="text-muted">${adj.link ? 'Link' : tamanoTexto(adj.tamano)}${adj.subidoPor ? ` · cargado por ${escapar(adj.subidoPor)}` : ''}</small>
            </div>
            ${adj.link
                ? `<a class="btn btn-sm hor-adjunto-accion" href="${escapar(linkSeguro(adj.link))}" target="_blank" rel="noopener noreferrer">Abrir</a>`
                : `<button type="button" class="btn btn-sm hor-adjunto-accion" onclick="adjuntosVer('${reg.id}', ${i})">Ver</button>
                   <button type="button" class="btn btn-sm hor-adjunto-accion" title="Descargar" aria-label="Descargar" onclick="adjuntosDescargar('${reg.id}', ${i})"><i class="bi bi-download"></i></button>`}
            <button type="button" class="btn btn-sm hor-adjunto-accion hor-adjunto-quitar" title="Quitar" aria-label="Quitar" onclick="adjuntosQuitar('${reg.id}', ${i})"><i class="bi bi-trash"></i></button>
        </li>`).join('')
        : '<li class="list-group-item text-muted small">Todavía no hay nada adjunto para este día.</li>';
}

window.adjuntosAbrir = function(asistenciaId) {
    const reg = registroPorId(asistenciaId);
    if (!reg) {
        showAlert('Ese día todavía no está guardado. Esperá un segundo y volvé a intentar.', 'warning');
        return;
    }
    asistenciaAbierta = asistenciaId;
    const el = modal();
    const corta = fecha => { const [a, m, d] = String(fecha).split('-'); return `${d}/${m}/${a}`; };
    const otros = diasDeLaMismaAusencia(reg);
    document.getElementById('adjuntos-subtitulo').textContent = `${reg.operarioNombre || ''} · ${corta(reg.fecha)}`
        + (otros.length ? ` · ausencia del ${corta(reg.ausenciaDesde)} al ${corta(reg.ausenciaHasta)}` : '');
    document.getElementById('adjuntos-a-todos-grupo').style.display = otros.length ? '' : 'none';
    document.getElementById('adjuntos-a-todos').checked = true;
    document.getElementById('adjuntos-a-todos-texto').textContent = `Adjuntarlo también a los otros ${otros.length} día${otros.length === 1 ? '' : 's'} de esta ausencia`;
    ['adjuntos-archivo', 'adjuntos-link', 'adjuntos-nombre'].forEach(id => { document.getElementById(id).value = ''; });
    renderizarLista();
    bootstrap.Modal.getOrCreateInstance(el).show();
};

// Si llegan cambios mientras la ventana está abierta (otra computadora adjuntó algo), se actualiza la lista.
export function refrescarAdjuntosAbiertos() {
    if (asistenciaAbierta && document.getElementById('modalAdjuntos')?.classList.contains('show')) renderizarLista();
}

// ---- Subir ----

function leerComoBase64(blob) {
    return new Promise((resolve, reject) => {
        const lector = new FileReader();
        lector.onload = () => resolve(String(lector.result).split(',')[1] || '');
        lector.onerror = () => reject(lector.error);
        lector.readAsDataURL(blob);
    });
}

// Achica las fotos (las del celular pesan 3–6 MB) a JPEG de 1800 px como máximo: se siguen leyendo bien.
async function achicarFoto(archivo) {
    if (!archivo.type.startsWith('image/') || archivo.type === 'image/gif' || archivo.type === 'image/svg+xml') return archivo;
    try {
        const imagen = await createImageBitmap(archivo);
        const escala = Math.min(1, LADO_MAXIMO_FOTO / Math.max(imagen.width, imagen.height));
        if (escala === 1 && archivo.size < 400 * 1024) return archivo;
        const lienzo = document.createElement('canvas');
        lienzo.width = Math.round(imagen.width * escala);
        lienzo.height = Math.round(imagen.height * escala);
        const ctx = lienzo.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, lienzo.width, lienzo.height);
        ctx.drawImage(imagen, 0, 0, lienzo.width, lienzo.height);
        const blob = await new Promise(resolve => lienzo.toBlob(resolve, 'image/jpeg', 0.82));
        if (!blob || blob.size >= archivo.size) return archivo;
        const nombre = archivo.name.replace(/\.[^.]+$/, '') + '.jpg';
        return new File([blob], nombre, { type: 'image/jpeg' });
    } catch {
        return archivo;   // Formato que el navegador no sabe abrir: se sube tal cual.
    }
}

// Revisa lo que se eligió para adjuntar. Devuelve el texto del problema, o null si está bien.
export function problemaDelAdjunto(archivo, textoLink) {
    if (textoLink && !linkSeguro(textoLink)) return 'El link tiene que empezar con http:// o https://';
    if (archivo && !/^(application\/pdf|image\/)/.test(archivo.type)) return 'Solo se pueden adjuntar PDF o fotos.';
    return null;
}

const nuevoId = prefijo => `${prefijo}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Prepara el archivo y/o el link: agrega al batch las partes del archivo (una sola vez, aunque después
// se vincule a varios días) y devuelve las entradas para guardar en la lista "adjuntos" de cada día.
// Si el archivo es demasiado grande, lanza un Error con el mensaje para mostrar.
export async function prepararAdjuntos({ archivo: original, textoLink, descripcion, operarioId, fecha }, batch) {
    const ahora = new Date().toISOString();
    const subidoPor = state.usuario?.usuario || '';
    const nuevos = [];
    if (original) {
        const archivo = await achicarFoto(original);
        if (archivo.size > MAXIMO_BYTES) {
            const error = new Error(`El archivo pesa ${tamanoTexto(archivo.size)}. El máximo es 5 MB: probá sacarle una foto o escanearlo con menos calidad.`);
            error.paraMostrar = true;
            throw error;
        }
        const base64 = await leerComoBase64(archivo);
        const id = nuevoId(`${fecha}_${operarioId}`);
        const partes = Math.max(1, Math.ceil(base64.length / CARACTERES_POR_PARTE));
        for (let n = 0; n < partes; n++) {
            batch.set(doc(getUserCollection('adjuntos'), `${id}_${n}`), {
                adjuntoId: id,
                operarioId: operarioId || '',
                fecha: fecha || '',
                parte: n,
                partes,
                datos: base64.slice(n * CARACTERES_POR_PARTE, (n + 1) * CARACTERES_POR_PARTE)
            });
        }
        nuevos.push({ id, nombre: descripcion || archivo.name, archivo: archivo.name, tipo: archivo.type, tamano: archivo.size, partes, subidoPor, subidoEn: ahora });
    }
    const link = textoLink ? linkSeguro(textoLink) : '';
    if (link) {
        nuevos.push({ id: nuevoId('link'), link, nombre: (!original && descripcion) || 'Link', subidoPor, subidoEn: ahora });
    }
    return nuevos;
}

// Los otros días de la misma ausencia (cargada de una vez con "Falta justificada" para varios días).
function diasDeLaMismaAusencia(reg) {
    if (!reg?.ausenciaId) return [];
    return (state.asistenciaData || []).filter(r => r.id !== reg.id && r.ausenciaId === reg.ausenciaId);
}

window.adjuntosGuardar = async function() {
    const reg = registroPorId(asistenciaAbierta);
    if (!reg) return;
    const archivo = document.getElementById('adjuntos-archivo').files?.[0];
    const textoLink = document.getElementById('adjuntos-link').value.trim();
    const descripcion = document.getElementById('adjuntos-nombre').value.trim();

    if (!archivo && !textoLink) {
        showAlert('Elegí un archivo o pegá un link.', 'warning');
        return;
    }
    const problema = problemaDelAdjunto(archivo, textoLink);
    if (problema) {
        showAlert(problema, 'warning');
        return;
    }

    const boton = document.getElementById('adjuntos-guardar');
    boton.disabled = true;
    const textoBoton = boton.innerHTML;
    boton.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Subiendo…';
    try {
        const batch = writeBatch(state.db);
        const nuevos = await prepararAdjuntos({ archivo, textoLink, descripcion, operarioId: reg.operarioId, fecha: reg.fecha }, batch);
        const aTodos = document.getElementById('adjuntos-a-todos-grupo')?.style.display !== 'none' && document.getElementById('adjuntos-a-todos')?.checked;
        const dias = [reg, ...(aTodos ? diasDeLaMismaAusencia(reg) : [])];
        dias.forEach(r => batch.update(doc(getUserCollection('asistencia'), r.id), { adjuntos: [...listaDe(r), ...nuevos] }));
        await batch.commit();
        showNotification(`${nuevos.length > 1 ? 'Archivo y link adjuntados' : 'Adjuntado'}${dias.length > 1 ? ` a los ${dias.length} días de la ausencia` : ''}.`, 'success');
        ['adjuntos-archivo', 'adjuntos-link', 'adjuntos-nombre'].forEach(i => { document.getElementById(i).value = ''; });
        renderizarLista();
    } catch (e) {
        console.error('Error adjuntando:', e);
        showAlert(e.paraMostrar ? e.message : 'No se pudo adjuntar. Revisá la conexión y volvé a intentar.', e.paraMostrar ? 'warning' : 'danger');
    } finally {
        boton.disabled = false;
        boton.innerHTML = textoBoton;
    }
};

// ---- Ver y descargar ----

async function bajarArchivo(adj) {
    const pedazos = [];
    for (let n = 0; n < (adj.partes || 1); n++) {
        const snap = await getDoc(doc(getUserCollection('adjuntos'), `${adj.id}_${n}`));
        if (!snap.exists()) throw new Error(`Falta la parte ${n} de ${adj.id}`);
        pedazos.push(snap.data().datos || '');
    }
    const binario = atob(pedazos.join(''));
    const bytes = new Uint8Array(binario.length);
    for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
    return new Blob([bytes], { type: adj.tipo || 'application/octet-stream' });
}

window.adjuntosVer = async function(asistenciaId, indice) {
    const adj = listaDe(registroPorId(asistenciaId))[indice];
    if (!adj || adj.link) return;
    // La pestaña se abre ya (si se abre después de esperar, el navegador la bloquea) y se llena al terminar de bajar.
    const pestana = window.open('', '_blank');
    pestana?.document.write('<p style="font-family:sans-serif;color:#555;padding:1rem">Abriendo…</p>');
    try {
        const url = URL.createObjectURL(await bajarArchivo(adj));
        if (pestana) pestana.location.href = url;
        else window.location.assign(url);
        setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
    } catch (e) {
        console.error('Error abriendo el adjunto:', e);
        pestana?.close();
        showAlert('No se pudo abrir el archivo. Revisá la conexión y volvé a intentar.', 'danger');
    }
};

window.adjuntosDescargar = async function(asistenciaId, indice) {
    const reg = registroPorId(asistenciaId);
    const adj = listaDe(reg)[indice];
    if (!adj || adj.link) return;
    try {
        const url = URL.createObjectURL(await bajarArchivo(adj));
        const enlace = document.createElement('a');
        enlace.href = url;
        enlace.download = `${reg.fecha}_${String(reg.operarioNombre || '').replace(/[^\p{L}\p{N}]+/gu, '_')}_${adj.archivo || adj.nombre}`;
        enlace.click();
        setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
    } catch (e) {
        console.error('Error descargando el adjunto:', e);
        showAlert('No se pudo descargar el archivo. Revisá la conexión y volvé a intentar.', 'danger');
    }
};

// ---- Quitar ----

const esArchivo = adj => adj?.id && !adj.link;
const borrarPartes = (batch, adj) => {
    for (let n = 0; n < (adj.partes || 1); n++) batch.delete(doc(getUserCollection('adjuntos'), `${adj.id}_${n}`));
};

// Borra días de asistencia. Un certificado compartido entre varios días se borra recién cuando
// ya no queda ningún día que lo use, así no quedan archivos sueltos ocupando lugar.
export async function eliminarAsistenciasConAdjuntos(ids) {
    const borrar = new Set(ids);
    const batch = writeBatch(state.db);
    const quedan = (state.asistenciaData || []).filter(r => !borrar.has(r.id));
    const vistos = new Set();
    ids.forEach(id => listaDe(registroPorId(id)).forEach(adj => {
        if (!esArchivo(adj) || vistos.has(adj.id)) return;
        vistos.add(adj.id);
        if (!quedan.some(r => listaDe(r).some(a => a.id === adj.id))) borrarPartes(batch, adj);
    }));
    ids.forEach(id => batch.delete(doc(getUserCollection('asistencia'), id)));
    await batch.commit();
}

export const eliminarAsistenciaConAdjuntos = id => eliminarAsistenciasConAdjuntos([id]);

// Quitar un adjunto lo saca de todos los días que lo comparten (es el mismo certificado).
window.adjuntosQuitar = function(asistenciaId, indice) {
    const reg = registroPorId(asistenciaId);
    const adj = listaDe(reg)[indice];
    if (!adj) return;
    const dias = adj.id
        ? (state.asistenciaData || []).filter(r => listaDe(r).some(a => a.id === adj.id))
        : [reg];
    const enVarios = dias.length > 1 ? ` Se quita de los ${dias.length} días que lo comparten.` : '';
    showConfirm(`¿Quitar "${escapar(adj.nombre || adj.link)}"?${enVarios}${esArchivo(adj) ? ' El archivo se borra y no se puede recuperar.' : ''}`, async () => {
        try {
            const batch = writeBatch(state.db);
            if (esArchivo(adj)) borrarPartes(batch, adj);
            dias.forEach(r => batch.update(doc(getUserCollection('asistencia'), r.id), {
                adjuntos: r.id === reg.id && !adj.id
                    ? listaDe(r).filter((_, i) => i !== indice)
                    : listaDe(r).filter(a => a.id !== adj.id)
            }));
            await batch.commit();
            showNotification('Adjunto quitado.', 'info');
            renderizarLista();
        } catch (e) {
            console.error('Error quitando el adjunto:', e);
            showAlert('No se pudo quitar. Revisá la conexión y volvé a intentar.', 'danger');
        }
    });
};
