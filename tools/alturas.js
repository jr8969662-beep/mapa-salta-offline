// Genera data/alturas.json: numeración (altura) estimada para las calles de Salta.
// 1) Calles con números reales de OpenStreetMap: se usan esos puntos como anclas.
// 2) Calles sin datos: se copia la numeración de las calles paralelas vecinas
//    (en Salta las paralelas comparten la numeración por cuadra). Se repite en rondas.
// Uso: node tools/alturas.js [--validar]
const fs = require('fs');
const path = require('path');
const RAIZ = path.join(__dirname, '..');

function normalizar(t) {
  if (!t) return '';
  let str = t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  str = str.replace(/\b(avenida|av\.?|calle|pasaje|pje\.?|ruta|rn|rp|general|gral\.?|a\.)\b/g, '');
  str = str.replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
  const numeros = { veinticinco: '25', veinte: '20', veintiocho: '28', veintisiete: '27', veintiseis: '26', veintinueve: '29', veinticuatro: '24', veintitres: '23', veintidos: '22', veintiuno: '21' };
  for (const [p, n] of Object.entries(numeros)) str = str.replace(new RegExp('\\b' + p + '\\b', 'g'), n);
  return str;
}

const RONDAS = +(process.env.RONDAS || 4);
const LAT0 = -24.79, KX = 111320 * Math.cos(LAT0 * Math.PI / 180), KY = 110540;
const xy = (lng, lat) => [(lng + 65.41) * KX, (lat - LAT0) * KY];

const calles = JSON.parse(fs.readFileSync(path.join(RAIZ, 'data/calles.geojson')));
const dirs = JSON.parse(fs.readFileSync(path.join(RAIZ, 'data/direcciones.geojson')));

// --- Calles agrupadas igual que la app (mismo orden de tramos) ---
const CALLES = new Map();
for (const f of calles.features) {
  const n = f.properties.name; if (!n || !f.geometry) continue;
  let c;
  if (f.geometry.type === 'LineString') c = f.geometry.coordinates;
  else if (f.geometry.type === 'Polygon') c = null; // la app lo cuenta como tramo, pero no sirve para numerar
  else continue;
  const k = normalizar(n);
  if (!CALLES.has(k)) CALLES.set(k, { k, nombre: n, tramos: [] });
  CALLES.get(k).tramos.push(c ? c.map(p => xy(p[0], p[1])) : null);
}

// --- Cadenas: tramos unidos punta con punta ---
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function armarCadenas(tramos) {
  const usado = tramos.map(t => !t);
  const cadenas = [];
  const fin = (i, r) => (r ? tramos[i][0] : tramos[i][tramos[i].length - 1]);
  const ini = (i, r) => (r ? tramos[i][tramos[i].length - 1] : tramos[i][0]);
  function grado(p, excl) { let g = 0; tramos.forEach((t, i) => { if (t && i !== excl && (d2(t[0], p) < 8 || d2(t[t.length - 1], p) < 8)) g++; }); return g; }
  while (true) {
    let s = -1;
    for (let i = 0; i < tramos.length; i++) if (!usado[i] && (grado(tramos[i][0], i) === 0 || grado(tramos[i][tramos[i].length - 1], i) === 0)) { s = i; break; }
    if (s < 0) s = usado.indexOf(false);
    if (s < 0) break;
    usado[s] = true;
    let rev = grado(tramos[s][tramos[s].length - 1], s) === 0 && grado(tramos[s][0], s) > 0;
    const cad = [[s, rev ? 1 : 0]];
    // extender hacia adelante
    for (;;) {
      const [li, lr] = cad[cad.length - 1]; const p = fin(li, lr);
      let mejor = null;
      tramos.forEach((t, i) => { if (usado[i]) return; const a = d2(t[0], p), b = d2(t[t.length - 1], p); const m = Math.min(a, b); if (m < 8 && (!mejor || m < mejor.m)) mejor = { i, r: b < a ? 1 : 0, m }; });
      if (!mejor) break; usado[mejor.i] = true; cad.push([mejor.i, mejor.r]);
    }
    // extender hacia atrás
    for (;;) {
      const [fi, fr] = cad[0]; const p = ini(fi, fr);
      let mejor = null;
      tramos.forEach((t, i) => { if (usado[i]) return; const a = d2(t[t.length - 1], p), b = d2(t[0], p); const m = Math.min(a, b); if (m < 8 && (!mejor || m < mejor.m)) mejor = { i, r: b < a ? 1 : 0, m }; });
      if (!mejor) break; usado[mejor.i] = true; cad.unshift([mejor.i, mejor.r]);
    }
    cadenas.push(cad);
  }
  return cadenas;
}

function geomCadena(tramos, cad) {
  const pts = [];
  for (const [i, r] of cad) { const t = r ? tramos[i].slice().reverse() : tramos[i]; for (const p of t) { if (pts.length && d2(pts[pts.length - 1], p) < 0.01) continue; pts.push(p); } }
  const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + d2(pts[i - 1], pts[i]));
  return { pts, s, largo: s[s.length - 1] };
}
function proyectar(g, p) {
  let mejor = { d: Infinity, s: 0 };
  for (let i = 1; i < g.pts.length; i++) {
    const a = g.pts[i - 1], b = g.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    const q = [a[0] + t * dx, a[1] + t * dy], d = d2(p, q);
    if (d < mejor.d) mejor = { d, s: g.s[i - 1] + t * Math.sqrt(L2), i };
  }
  return mejor;
}
function puntoEn(g, s) {
  for (let i = 1; i < g.pts.length; i++) if (g.s[i] >= s || i === g.pts.length - 1) {
    const a = g.pts[i - 1], b = g.pts[i], L = g.s[i] - g.s[i - 1] || 1, t = Math.max(0, Math.min(1, (s - g.s[i - 1]) / L));
    return { p: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], dir: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
  }
}

const mediana = a => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
function theilSen(P) { // P: [[s,n]]
  const sl = []; for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) if (Math.abs(P[j][0] - P[i][0]) > 15) sl.push((P[j][1] - P[i][1]) / (P[j][0] - P[i][0]));
  if (!sl.length) return null; const m = mediana(sl); const b = mediana(P.map(p => p[1] - m * p[0])); return { m, b };
}

// Número en la posición s de una cadena con anclas (interpolación; afuera, extrapola hasta 'extra' m)
function numEn(A, s, extra) {
  if (!A || A.length < 2) return null;
  if (s >= A[0][0] && s <= A[A.length - 1][0]) {
    for (let i = 1; i < A.length; i++) if (A[i][0] >= s) { const [s0, n0] = A[i - 1], [s1, n1] = A[i]; return s1 === s0 ? n0 : n0 + (n1 - n0) * (s - s0) / (s1 - s0); }
  }
  const ext = s < A[0][0];
  if ((ext ? A[0][0] - s : s - A[A.length - 1][0]) > extra) return null;
  const seg = ext ? A.slice(0, 4) : A.slice(-4); const f = theilSen(seg);
  if (!f || Math.abs(f.m) < 0.3 || Math.abs(f.m) > 3) return null;
  return f.m * s + f.b;
}

// Limpia anclas: ordena, junta muy cercanas, saca las que no siguen la tendencia local
function limpiar(P) {
  P = P.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const p of P) { const u = out[out.length - 1]; if (u && p[0] - u[0] < 4) { u[1] = (u[1] + p[1]) / 2; } else out.push([p[0], p[1]]); }
  const ok = out.filter((p, i) => {
    const vec = out.filter((q, j) => j !== i && Math.abs(q[0] - p[0]) < 350);
    if (vec.length < 2) return true;
    const f = theilSen(vec); if (!f) return true;
    return Math.abs(f.m * p[0] + f.b - p[1]) < 200;
  });
  return ok;
}

// --- Construir modelo ---
function construir(excluir) {
  const CAD = []; // {k, cad, g, A, c}
  for (const [k, c] of CALLES) for (const cad of armarCadenas(c.tramos)) { const g = geomCadena(c.tramos, cad); if (g.largo < 20) continue; CAD.push({ k, cad, g, A: null, real: [], c: 0 }); }
  const porCalle = new Map(); CAD.forEach(x => { if (!porCalle.has(x.k)) porCalle.set(x.k, []); porCalle.get(x.k).push(x); });

  for (const f of dirs.features) {
    if (f.geometry.type !== 'Point') continue;
    const k = normalizar(f.properties['addr:street']); const n = parseInt(f.properties['addr:housenumber']);
    if (!k || isNaN(n) || (excluir && excluir.has(k))) continue;
    const cs = porCalle.get(k); if (!cs) continue;
    const p = xy(f.geometry.coordinates[0], f.geometry.coordinates[1]);
    let mejor = null; for (const x of cs) { const r = proyectar(x.g, p); if (!mejor || r.d < mejor.r.d) mejor = { x, r }; }
    if (mejor && mejor.r.d < 50) mejor.x.real.push([mejor.r.s, n]);
  }
  for (const x of CAD) if (x.real.length >= 2) { const A = limpiar(x.real); if (A.length >= 2 && A[A.length - 1][0] - A[0][0] >= 30) { x.A = A; x.c = 1; } }

  for (let ronda = 1; ronda <= RONDAS; ronda++) {
    const listos = CAD.filter(x => x.A && x.c <= ronda);
    // índice espacial de segmentos de cadenas listas
    const G = new Map(), CEL = 250;
    listos.forEach((x, xi) => { for (let i = 1; i < x.g.pts.length; i++) { const a = x.g.pts[i - 1], b = x.g.pts[i]; const cx = Math.floor((a[0] + b[0]) / 2 / CEL), cy = Math.floor((a[1] + b[1]) / 2 / CEL); const key = cx + ',' + cy; if (!G.has(key)) G.set(key, []); G.get(key).push([x, i]); } });
    let nuevos = 0;
    for (const x of CAD) {
      if (x.A) continue;
      const M = [];
      for (let s = 10; s <= x.g.largo - 10 + 0.1; s += 40) {
        const { p, dir } = puntoEn(x.g, s);
        const cx = Math.floor(p[0] / CEL), cy = Math.floor(p[1] / CEL);
        const porOtra = new Map();
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
          const L = G.get((cx + dx) + ',' + (cy + dy)); if (!L) continue;
          for (const [y, i] of L) {
            if (y.k === x.k) continue;
            const a = y.g.pts[i - 1], b = y.g.pts[i], sx = b[0] - a[0], sy = b[1] - a[1], Ls = Math.hypot(sx, sy); if (Ls < 1) continue;
            const ux = sx / Ls, uy = sy / Ls; if (Math.abs(ux * dir[0] + uy * dir[1]) < 0.94) continue; // paralela (±20°)
            const t = ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy); if (t < 0 || t > Ls) continue; // la perpendicular cae en el segmento
            const q = [a[0] + t * ux, a[1] + t * uy], d = d2(p, q); if (d < 25 || d > 450) continue;
            const prev = porOtra.get(y); if (prev && prev.d <= d) continue;
            const n = numEn(y.A, y.g.s[i - 1] + t, 120); if (n == null) continue;
            porOtra.set(y, { d, n });
          }
        }
        const cand = [...porOtra.values()].sort((a, b) => a.d - b.d).slice(0, 2);
        if (!cand.length) continue;
        if (cand.length === 2 && Math.abs(cand[0].n - cand[1].n) > 120) continue;
        const w = cand.reduce((t, c) => t + 1 / c.d, 0), n = cand.reduce((t, c) => t + c.n / c.d, 0) / w;
        M.push([s, n]);
      }
      if (process.env.DBG && process.env.DBG.split(",").includes(x.k)) console.log("DBG", ronda, x.k, Math.round(x.g.largo), JSON.stringify(M.map(m => [Math.round(m[0]), Math.round(m[1])])));
      // continuación de la misma calle (tramos cortados): misma numeración siguiendo el eje
      const C = continuar(x, porCalle.get(x.k), ronda);
      if (C.length) { const usados = new Set(C.map(c => c[0])); for (const m of M) if (!usados.has(m[0])) C.push(m); M.length = 0; C.sort((a, b) => a[0] - b[0]).forEach(c => M.push(c)); }
      const corta = x.g.largo < 130;
      if (M.length < (corta ? 2 : 3) || M[M.length - 1][0] - M[0][0] < (corta ? 35 : 80)) continue;
      const coherente = (Q) => { const f = theilSen(Q); if (!f) return false; let sube = 0, baja = 0; for (let i = 1; i < Q.length; i++) { if (Q[i][1] > Q[i - 1][1]) sube++; else if (Q[i][1] < Q[i - 1][1]) baja++; }
        return Math.max(sube, baja) / Math.max(1, sube + baja) >= 0.8 && Math.abs(f.m) >= 0.35 && Math.abs(f.m) <= 2.5; };
      let elegido = null;
      if (coherente(M)) elegido = M;
      else { // se descartan muestras sueltas que no siguen la tendencia
        const f = theilSen(M); if (!f) continue;
        const M2 = M.filter(m => Math.abs(f.m * m[0] + f.b - m[1]) < 80);
        if (M2.length >= Math.max(corta ? 2 : 3, Math.ceil(M.length * 0.7)) && coherente(M2)) elegido = M2; }
      if (!elegido) continue;
      x.A = limpiar(elegido.concat(x.real)); x.c = ronda + 1; nuevos++;
    }
    if (!nuevos) break;
  }
  return CAD;
}

// Muestras para un tramo sin datos usando otro tramo de la MISMA calle que sí tiene (si van en línea)
function continuar(x, hermanos, ronda) {
  const out = [];
  if (!hermanos) return out;
  for (const y of hermanos) {
    if (y === x || !y.A || y.c > ronda || y.A.length < 2) continue;
    const P = y.A.map(([s, n]) => [puntoEn(y.g, s).p, n]);
    const a = P[0][0], b = P[P.length - 1][0], L = d2(a, b); if (L < 60) continue;
    const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    const ejes = P.map(([q, n]) => [(q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1], n]);
    const f = theilSen(ejes.length > 4 ? ejes : ejes); if (!f || Math.abs(f.m) < 0.35 || Math.abs(f.m) > 2.5) continue;
    for (let s = 10; s <= x.g.largo - 10 + 0.1; s += 40) {
      const { p, dir } = puntoEn(x.g, s);
      if (Math.abs(dir[0] * u[0] + dir[1] * u[1]) < 0.9) continue;
      const w = (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1], v = Math.abs(-(p[0] - a[0]) * u[1] + (p[1] - a[1]) * u[0]);
      if (v > 40) continue;
      const lejos = w < ejes[0][0] ? ejes[0][0] - w : w > ejes[ejes.length - 1][0] ? w - ejes[ejes.length - 1][0] : 0;
      if (lejos > 400) continue;
      const cerca = ejes.slice().sort((q, r) => Math.abs(q[0] - w) - Math.abs(r[0] - w)).slice(0, 4);
      const g = theilSen(cerca) || f; const m = Math.abs(g.m) >= 0.35 && Math.abs(g.m) <= 2.5 ? g : f;
      out.push([s, m.m * w + m.b]);
    }
    if (out.length) break;
  }
  return out;
}

// Posición (s) para un número en una cadena (lo mismo que hará la app)
function sDeNum(A, N, largo) {
  let mejor = null;
  for (let i = 1; i < A.length; i++) {
    const [s0, n0] = A[i - 1], [s1, n1] = A[i];
    if (N >= Math.min(n0, n1) && N <= Math.max(n0, n1) && n1 !== n0) { const gap = Math.abs(n1 - n0); if (!mejor || gap < mejor.gap) mejor = { s: s0 + (N - n0) * (s1 - s0) / (n1 - n0), gap }; }
  }
  if (mejor) return mejor.s;
  for (const ext of [0, 1]) {
    const seg = ext ? A.slice(-4) : A.slice(0, 4); const f = theilSen(seg); if (!f || Math.abs(f.m) < 0.3 || Math.abs(f.m) > 3) continue;
    const s = (N - f.b) / f.m;
    if (ext ? (s > A[A.length - 1][0] && s <= largo + 60) : (s < A[0][0] && s >= -60)) return Math.max(0, Math.min(largo, s));
  }
  return null;
}

if (process.argv.includes('--validar')) {
  // Se esconde cada calle con datos reales y se estima solo con sus vecinas
  const base = construir(null);
  const conDatos = [...new Set(base.filter(x => x.c === 1 && x.real.length >= 4).map(x => x.k))];
  const errores = []; let sinDato = 0, total = 0;
  const lotes = 8;
  for (let l = 0; l < lotes; l++) {
    const ex = new Set(conDatos.filter((_, i) => i % lotes === l));
    const M = construir(ex);
    for (const x of base.filter(b => ex.has(b.k) && b.c === 1)) {
      const y = M.find(m => m.k === x.k && m.cad[0][0] === x.cad[0][0]);
      for (const [s, n] of x.real) {
        total++;
        if (!y || !y.A) { sinDato++; continue; }
        const se = sDeNum(y.A, n, y.g.largo); if (se == null) { sinDato++; continue; }
        errores.push(Math.abs(se - s));
      }
    }
  }
  errores.sort((a, b) => a - b);
  const q = p => Math.round(errores[Math.floor(errores.length * p)] || 0);
  console.log(`Validación: ${total} números reales escondidos; estimados ${errores.length} (${Math.round(100 * errores.length / total)}%), sin estimar ${sinDato}`);
  console.log(`Error: mediana ${q(0.5)} m, 75% <= ${q(0.75)} m, 90% <= ${q(0.9)} m`);
  const cuadra = errores.filter(e => e <= 60).length; console.log(`Dentro de media cuadra (60 m): ${Math.round(100 * cuadra / errores.length)}%`);
  process.exit(0);
}

const CAD = construir(null);
const out = { v: 1, generado: new Date().toISOString().slice(0, 10), calles: {} };
let n1 = 0, n2 = 0;
for (const x of CAD) {
  if (!x.A) continue;
  if (x.c === 1) n1++; else n2++;
  (out.calles[x.k] = out.calles[x.k] || []).push({ t: x.cad, a: x.A.map(([s, n]) => [Math.round(s), Math.round(n)]), c: x.c });
}
const totalCalles = CALLES.size, conAltura = Object.keys(out.calles).length;
fs.writeFileSync(path.join(RAIZ, 'data/alturas.json'), JSON.stringify(out));
console.log(`Calles: ${totalCalles}; con altura: ${conAltura} (${Math.round(100 * conAltura / totalCalles)}%) · cadenas con datos reales ${n1}, estimadas ${n2}`);
console.log('Tamaño:', fs.statSync(path.join(RAIZ, 'data/alturas.json')).size, 'bytes');
if (process.env.DIAG) {
  const bands = {}; for (const x of CAD) { const m = puntoEn(x.g, x.g.largo / 2).p; const r = Math.floor(Math.hypot(m[0], m[1] + 100) / 1000); const b = bands[r] = bands[r] || [0, 0]; b[1] += x.g.largo; if (x.A) b[0] += x.g.largo; }
  for (const r of Object.keys(bands).sort((a, b) => a - b)) if (r < 15) console.log(`${r}-${+r + 1} km: ${Math.round(bands[r][1] / 1000)} km de calle, ${Math.round(100 * bands[r][0] / bands[r][1])}% con altura`);
}
if (process.env.LEJOS) {
  const base = construir(null);
  const lej = base.filter(x => x.c === 1 && x.real.length >= 3).filter(x => { const m = puntoEn(x.g, x.g.largo / 2).p; return Math.hypot(m[0], m[1] + 100) > +process.env.LEJOS; });
  const ex = new Set(lej.map(x => x.k)); const M = construir(ex); const e = []; let tot = 0; const porRonda = {};
  for (const x of lej) { const y = M.find(m => m.k === x.k && m.cad[0][0] === x.cad[0][0]); for (const [s, n] of x.real) { tot++; if (!y || !y.A) continue; const se = sDeNum(y.A, n, y.g.largo); if (se == null) continue; const err = Math.abs(se - s); e.push(err); (porRonda[y.c] = porRonda[y.c] || []).push(err); } }
  e.sort((a, b) => a - b);
  console.log(`Lejos (>${process.env.LEJOS} m, ${ex.size} calles escondidas): ${tot} números, estimados ${e.length}; mediana ${Math.round(e[e.length >> 1])} m, 90% <= ${Math.round(e[Math.floor(e.length * .9)])} m, dentro de 60 m ${Math.round(100 * e.filter(v => v <= 60).length / e.length)}%`);
  for (const r of Object.keys(porRonda)) { const a = porRonda[r].sort((p, q) => p - q); console.log(` ronda ${r}: ${a.length} · mediana ${Math.round(a[a.length >> 1])} m · <=60m ${Math.round(100 * a.filter(v => v <= 60).length / a.length)}%`); }
}
if (process.env.FALTAN) {
  const R = +process.env.FALTAN; const m = new Map();
  for (const x of CAD) { const p = puntoEn(x.g, x.g.largo / 2).p; const r = Math.hypot(p[0] + 60, p[1] + 90); if (r > R) continue; const e = m.get(x.k) || { si: 0, no: 0, nombre: CALLES.get(x.k).nombre, r }; if (x.A) e.si += x.g.largo; else e.no += x.g.largo; e.r = Math.min(e.r, r); m.set(x.k, e); }
  const f = [...m.values()].filter(e => e.no > 30).sort((a, b) => b.no - a.no);
  console.log(`Radio ${R} m: ${m.size} calles, ${f.length} con tramos sin altura`);
  f.forEach(e => console.log(`${Math.round(e.no)} m sin / ${Math.round(e.si)} m con · ${Math.round(e.r)} m · ${e.nombre}`));
}
if (process.env.COBER) {
  const NO = /acceso|salida|estacionamiento|gnc|nafta|^pasaje [a-h]$|escalera|sendero|mirador|rotonda|ascenso|peatones|solo buses|puente/i;
  for (const R of [1000, 1500, 2000, 2500]) { let si = 0, tot = 0, cs = new Set(), cc = new Set(); for (const x of CAD) { const n = CALLES.get(x.k).nombre; if (NO.test(n)) continue; const p = puntoEn(x.g, x.g.largo / 2).p; if (Math.hypot(p[0] + 60, p[1] + 90) > R) continue; tot += x.g.largo; cs.add(x.k); if (x.A) { si += x.g.largo; cc.add(x.k); } } console.log(`hasta ${R} m de la plaza: ${Math.round(100 * si / tot)}% de los metros de calle, ${cc.size}/${cs.size} calles`); }
}
