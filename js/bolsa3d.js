// Bolsa 3D de la ficha del producto.
// Se dibuja con Three.js (ya cargado en index.html como window.THREE, r128) a partir de las medidas del producto:
// no hay archivos de modelos. Entra de escala 0 a 1 girando y después queda flotando y girando despacio.

const COLORES = {
    transparente: { color: 0xb9d3ea, opacidad: 0.55, brillo: '#9fd3ff' },
    natural: { color: 0xf3f1ea, opacidad: 0.78, brillo: '#fff3d6' },
    blanco: { color: 0xe9e9ee, opacidad: 0.97, brillo: '#ffffff' },
    negro: { color: 0x1c1c22, opacidad: 1, brillo: '#8a7dff' },
    verde: { color: 0x2f9d58, opacidad: 0.95, brillo: '#5dffa0' },
    azul: { color: 0x2f6fd6, opacidad: 0.92, brillo: '#6fb4ff' },
    rojo: { color: 0xd23b3b, opacidad: 0.94, brillo: '#ff7a7a' },
    amarillo: { color: 0xf2c230, opacidad: 0.94, brillo: '#ffe27a' },
    naranja: { color: 0xf07a1f, opacidad: 0.95, brillo: '#ffb36b' },
};
export const TIPOS_BOLSA = ['lisa', 'camiseta', 'manija', 'basura', 'lena'];

let visor = null;   // { renderer, escena, camara, grupo, host, t0, clave, cuadro }

const suave = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const salidaElastica = x => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };

// Ruido simple y repetible para las arrugas del plástico.
function ruido(semilla) {
    const ondas = Array.from({ length: 7 }, (_, i) => {
        const r = Math.sin(semilla * 12.9898 + i * 78.233) * 43758.5453;
        const f = r - Math.floor(r);
        return { fu: 2 + f * 9, fv: 2 + ((f * 7.13) % 1) * 11, fase: f * 6.283, amp: 1 / (1 + i * 0.6) };
    });
    return (u, v) => ondas.reduce((s, o) => s + o.amp * Math.sin(o.fu * u * 6.283 + o.fase) * Math.sin(o.fv * v * 3.1416 + o.fase * 1.7), 0) / 3;
}

// Textura de relieve: arrugas finas y estiradas, como el film de polietileno.
function texturaArrugas(THREE) {
    const lado = 256, c = document.createElement('canvas');
    c.width = c.height = lado;
    const g = c.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, lado, lado);
    for (let i = 0; i < 160; i++) {
        const x = Math.random() * lado, y = Math.random() * lado, largo = 20 + Math.random() * 90, ang = (Math.random() - 0.5) * 0.9 + Math.PI / 2;
        g.strokeStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '0,0,0'},${0.05 + Math.random() * 0.12})`;
        g.lineWidth = 0.6 + Math.random() * 2.2;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(ang) * largo, y + Math.sin(ang) * largo); g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(2, 3);
    return t;
}

// Recortes (agujero de la manija, malla de la bolsa de leña) dibujados en un mapa de transparencia.
// La coordenada u va de un costado al otro de la bolsa (igual adelante y atrás) y v de abajo hacia arriba.
function mapaRecortes(THREE, tipo) {
    if (tipo !== 'manija' && tipo !== 'lena') return null;
    const ancho = 256, alto = 512, c = document.createElement('canvas');
    c.width = ancho; c.height = alto;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, ancho, alto);
    g.fillStyle = '#000';
    if (tipo === 'manija') {
        g.beginPath(); g.ellipse(ancho / 2, alto * 0.085, ancho * 0.17, alto * 0.028, 0, 0, Math.PI * 2); g.fill();
    } else {
        // Malla: rombos calados en todo el cuerpo salvo la faja de arriba (donde va el cordón).
        const paso = 14;
        for (let y = alto * 0.1; y < alto - 4; y += paso) for (let x = (Math.floor(y / paso) % 2) * paso / 2; x < ancho; x += paso) {
            g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); g.fill();
        }
    }
    const t = new THREE.CanvasTexture(c);
    t.flipY = true;
    return t;
}

// Superficie de la bolsa: un tubo aplanado con fondo sellado; la boca y las manijas según el tipo.
function geometriaBolsa(THREE, { ancho, largo, tipo, semilla }) {
    const escala = 2.1 / Math.max(ancho, largo);
    const w = ancho * escala / 2, h = largo * escala;
    const nu = 96, nv = 72, n = ruido(semilla);
    const pos = [], uv = [], idx = [];
    for (let j = 0; j <= nv; j++) {
        const v = j / nv;
        for (let i = 0; i <= nu; i++) {
            const u = i / nu, fi = u * Math.PI * 2;
            const c = Math.cos(fi), s = Math.sin(fi);
            let xn = Math.sign(c) * Math.pow(Math.abs(c), 0.45);         // caras casi planas, bordes redondeados
            let alturaTope = h, fuelle = 0.2;
            if (tipo === 'camiseta') {
                const a = Math.abs(xn);
                // Boca en U al medio y dos manijas a los costados
                alturaTope = a > 0.46 ? h : h * (0.7 + 0.3 * Math.pow(a / 0.46, 5));
                fuelle = 0.24;
            } else if (tipo === 'lena') fuelle = 0.3;
            let y = v * alturaTope;
            // Profundidad: cero en el fondo sellado, panza al medio
            let prof = w * fuelle * suave(0, 0.14, v) * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, v * 1.05)));
            if (tipo === 'camiseta' && Math.abs(xn) > 0.46) prof *= 1 - suave(0.7, 1, v);   // las manijas se cierran arriba
            if (tipo === 'manija') prof *= 1 - 0.65 * suave(0.75, 1, v);
            let x = xn * w * (1 + 0.04 * Math.sin(Math.PI * v));
            if (tipo === 'basura') {
                // Cuello atado: se junta arriba y deja un copete
                const junta = suave(0.76, 0.9, v), copete = suave(0.93, 1, v);
                const f = 1 - junta * 0.9 + copete * 0.22;
                x *= f; prof *= (1 - junta * 0.88 + copete * 0.15);
                y = v * h * (1 - junta * 0.05);
            }
            const z = s * prof * Math.sqrt(1 - 0.82 * xn * xn);
            // Arrugas: más marcadas cerca de la boca y del fondo
            const arruga = n(u, v) * w * (0.025 + 0.035 * suave(0.6, 1, v) + 0.02 * (1 - suave(0, 0.2, v)));
            pos.push(x + arruga * 0.3 * Math.sign(c), y - h / 2 + arruga * 0.25, z + arruga * Math.sign(s || 1));
            uv.push((xn + 1) / 2, v);
        }
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
        const a = j * (nu + 1) + i, b = a + nu + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return { geo, w, h };
}

// Reflejos realistas: un "estudio" con paneles de luz convertido en mapa de entorno.
function entornoEstudio(THREE, renderer) {
    const escena = new THREE.Scene();
    escena.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ color: 0x2a2440, side: THREE.BackSide })));
    const panel = (x, y, z, sx, sy, intensidad) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(sx, sy), new THREE.MeshBasicMaterial({ color: new THREE.Color(intensidad, intensidad, intensidad) }));
        m.position.set(x, y, z); m.lookAt(0, 0, 0); escena.add(m);
    };
    panel(-3.5, 2, 3, 3, 4, 6); panel(3.8, 1, 2, 2, 3, 3); panel(0, 4.6, 0, 5, 2, 4); panel(0, -1, -4.5, 6, 2, 1.5);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const mapa = pmrem.fromScene(escena, 0.04).texture;
    pmrem.dispose();
    return mapa;
}

function crearVisor(host) {
    const THREE = window.THREE;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);
    const escena = new THREE.Scene();
    escena.environment = entornoEstudio(THREE, renderer);
    const camara = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camara.position.set(0, 0.1, 3.9);
    escena.add(new THREE.HemisphereLight(0xffffff, 0x2a2050, 0.25));
    const clave = new THREE.DirectionalLight(0xffffff, 1.0); clave.position.set(-3, 2.5, 2.5); escena.add(clave);
    const relleno = new THREE.DirectionalLight(0xc9b8ff, 0.25); relleno.position.set(3, 0, 2); escena.add(relleno);
    const contra = new THREE.DirectionalLight(0xbfd8ff, 0.9); contra.position.set(2.5, 1.5, -3); escena.add(contra);
    const grupo = new THREE.Group();
    escena.add(grupo);
    const v = { renderer, escena, camara, grupo, host, t0: performance.now(), clave: null, cuadro: 0, arrugas: texturaArrugas(THREE) };
    const animar = ahora => {
        v.cuadro = requestAnimationFrame(animar);
        if (document.hidden || !host.isConnected || host.offsetParent === null) return;
        const w = host.clientWidth, h = host.clientHeight;
        if (w && h && (renderer.domElement.width !== Math.round(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.round(h * renderer.getPixelRatio()))) {
            renderer.setSize(w, h, false); camara.aspect = w / h; camara.updateProjectionMatrix();
        }
        // La cámara se aleja lo justo para que la bolsa entre entera (con margen para el rebote y el balanceo)
        if (v.tam && camara.aspect) {
            const tanMedio = Math.tan(camara.fov * Math.PI / 360);
            const distancia = Math.max(v.tam.alto / 2 / tanMedio, v.tam.ancho / 2 / (tanMedio * camara.aspect)) * 1.32 + 0.3;
            camara.position.z += (distancia - camara.position.z) * 0.2;
        }
        const t = (ahora - v.t0) / 1000;
        const entrada = Math.min(1, t / 1.3);
        const escala = Math.max(0.0001, salidaElastica(entrada));
        grupo.scale.setScalar(escala);
        // Mientras entra da una vuelta completa y frena; después se balancea de un lado al otro (una bolsa es plana:
        // de canto no se ve) y queda flotando.
        const vuelta = (1 - Math.pow(1 - entrada, 3)) * Math.PI * 2;
        grupo.rotation.y = vuelta - Math.PI * 2 + Math.sin(t * 0.55) * 0.95 * Math.min(1, t / 1.3);
        grupo.rotation.z = Math.sin(t * 1.1) * 0.05;
        grupo.rotation.x = Math.sin(t * 0.8) * 0.04;
        grupo.position.y = Math.sin(t * 1.6) * 0.07;
        renderer.render(escena, camara);
    };
    v.cuadro = requestAnimationFrame(animar);
    return v;
}

function vaciar(grupo) {
    while (grupo.children.length) {
        const o = grupo.children.pop();
        o.traverse?.(x => { x.geometry?.dispose(); if (x.material) { x.material.alphaMap?.dispose(); x.material.dispose(); } });
    }
}

/**
 * Muestra (o actualiza) la bolsa en el contenedor.
 * @returns {string|null} el color del resplandor, o null si no se pudo dibujar.
 */
export function mostrarBolsa(host, { clave, ancho, largo, tipo = 'lisa', color = 'transparente' }) {
    const THREE = window.THREE;
    if (!THREE || !host) return null;
    try {
        if (!visor || visor.host !== host) visor = crearVisor(host);
    } catch (e) {
        console.warn('No se pudo iniciar el dibujo 3D de la bolsa:', e);
        return null;
    }
    const estilo = COLORES[color] || COLORES.transparente;
    const firma = `${clave}|${ancho}|${largo}|${tipo}|${color}`;
    if (visor.clave === firma) return estilo.brillo;
    visor.clave = firma;
    vaciar(visor.grupo);

    const semilla = [...String(clave)].reduce((s, ch) => s + ch.charCodeAt(0), 0) || 1;
    const { geo, w, h } = geometriaBolsa(THREE, { ancho: Math.max(1, ancho || 30), largo: Math.max(1, largo || 40), tipo, semilla });
    const transparente = estilo.opacidad < 0.9;
    const material = new THREE.MeshPhysicalMaterial({
        color: estilo.color,
        roughness: color === 'negro' ? 0.42 : 0.3,
        metalness: 0,
        clearcoat: 0.85, clearcoatRoughness: 0.22,
        reflectivity: 0.5,
        bumpMap: visor.arrugas, bumpScale: 0.012,
        roughnessMap: visor.arrugas,
        envMapIntensity: color === 'blanco' || color === 'natural' ? 0.7 : 1.1,
        side: THREE.DoubleSide,
        transparent: transparente,
        opacity: estilo.opacidad,
        depthWrite: !transparente,
        alphaMap: mapaRecortes(THREE, tipo),
        alphaTest: tipo === 'manija' || tipo === 'lena' ? 0.5 : 0,
    });
    if (material.alphaMap && !transparente) material.transparent = false;
    visor.tam = { ancho: w * 2.1, alto: h * 1.05 };
    const bolsa = new THREE.Mesh(geo, material);
    visor.grupo.add(bolsa);

    if (tipo === 'basura') {
        // Precinto en el cuello
        const precinto = new THREE.Mesh(new THREE.TorusGeometry(w * 0.13, w * 0.035, 12, 32),
            new THREE.MeshPhysicalMaterial({ color: 0xf2c230, roughness: 0.35, clearcoat: 0.6 }));
        precinto.rotation.x = Math.PI / 2;
        precinto.position.y = h * 0.9 - h / 2 - h * 0.045;
        visor.grupo.add(precinto);
    } else if (tipo === 'lena') {
        // Cordón de cierre
        const cordon = new THREE.Mesh(new THREE.TorusGeometry(w * 0.98, w * 0.022, 8, 64),
            new THREE.MeshStandardMaterial({ color: 0xf5f5f5, roughness: 0.8 }));
        cordon.rotation.x = Math.PI / 2;
        cordon.scale.set(1, 0.28, 1);
        cordon.position.y = h * 0.95 - h / 2;
        visor.grupo.add(cordon);
    }
    visor.t0 = performance.now();   // la entrada (escala 0 → 1) vuelve a empezar con cada producto
    return estilo.brillo;
}
