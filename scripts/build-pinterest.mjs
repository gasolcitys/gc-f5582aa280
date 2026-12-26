// Pines de Pinterest automáticos: una vez al día crea las imágenes (1000×1500) de las provincias y municipios
// que tocan y los feeds RSS por comunidad (gasolcitys.com/pinterest/<comunidad>.xml). Pinterest lee cada feed
// a diario y publica sus entradas nuevas como pines en el tablero conectado a ese feed.
//
// Uso: node scripts/build-pinterest.mjs --toca                         sale con 0 si hoy toca generar (si no, con 1)
//      node scripts/build-pinterest.mjs <pin-datos.json> <dir-imagenes> [--forzar]
//      node scripts/build-pinterest.mjs --feeds                        reescribe solo los feeds con lo ya generado
// pin-datos.json lo escribe build-seo.mjs con PIN_DATOS=<ruta>. Las imágenes se suben a la rama «pinterest-img»
// (ver .github/workflows/stats.yml) y Pinterest las copia al crear el pin.
// Necesita @resvg/resvg-js; RESVG_DIR = carpeta donde está instalado (npm i --prefix <carpeta>).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = 'https://gasolcitys.com';
const IMG_BASE = 'https://raw.githubusercontent.com/gasolcitys/gc-f5582aa280/pinterest-img';
const ROOT = new URL('../', import.meta.url);
const F_ESTADO = new URL('data/pinterest-estado.json', ROOT);
const DIR_FEEDS = new URL('pinterest/', ROOT);
const FUENTES = new URL('scripts/fuentes/', ROOT);
const HORA_MIN = 8;              // no antes de las 8:00 de Madrid (los precios del día ya están asentados)
const DIAS_FEED = 4;             // días que se queda cada entrada en el feed: así ninguna comunidad se queda con el feed vacío
const ARRANQUE = 14;             // días de arranque suave con la cuenta nueva
// 25 pines al día como máximo: cabe en las 1.000 operaciones al mes del plan gratuito de Make (≈ pines + 2 por día)
const RITMO = { arranque: { prov: 15, mun: 0 }, normal: { prov: 18, mun: 7 } };

// IDCCAA del Ministerio -> [nombre del tablero, feed]. Ceuta y Melilla comparten tablero.
const CCAA = {
  '01': ['Andalucía', 'andalucia'], '02': ['Aragón', 'aragon'], '03': ['Asturias', 'asturias'], '04': ['Baleares', 'baleares'],
  '05': ['Canarias', 'canarias'], '06': ['Cantabria', 'cantabria'], '07': ['Castilla-La Mancha', 'castilla-la-mancha'],
  '08': ['Castilla y León', 'castilla-y-leon'], '09': ['Cataluña', 'cataluna'], '10': ['Comunidad Valenciana', 'comunidad-valenciana'],
  '11': ['Extremadura', 'extremadura'], '12': ['Galicia', 'galicia'], '13': ['Madrid', 'madrid'], '14': ['Región de Murcia', 'murcia'],
  '15': ['Navarra', 'navarra'], '16': ['País Vasco', 'pais-vasco'], '17': ['La Rioja', 'la-rioja'],
  '18': ['Ceuta y Melilla', 'ceuta-y-melilla'], '19': ['Ceuta y Melilla', 'ceuta-y-melilla']
};

// Los feeds llevan solo pines desde este día: lo anterior ya se publicó por otra vía (Make, hasta el 15-dic-2026) o se descartó.
const RSS_DESDE = '2026-12-26';
// IDCCAA -> nombre exacto del tablero de Pinterest (el flujo de Pipedream busca el tablero por este nombre)
const TABLERO = {
  '01': 'Gasolineras baratas en Andalucía', '02': 'Gasolineras baratas en Aragón', '03': 'Gasolineras baratas en Asturias',
  '04': 'Gasolineras baratas en Baleares', '05': 'Gasolineras baratas en Canarias', '06': 'Gasolineras baratas en Cantabria',
  '07': 'Gasolineras baratas en Castilla-La Mancha', '08': 'Gasolineras baratas en Castilla y León', '09': 'Gasolineras baratas en Cataluña',
  '10': 'Gasolineras baratas en la Comunidad Valenciana', '11': 'Gasolineras baratas en Extremadura', '12': 'Gasolineras baratas en Galicia',
  '13': 'Gasolineras baratas en Madrid', '14': 'Gasolineras baratas en la Región de Murcia', '15': 'Gasolineras baratas en Navarra',
  '16': 'Gasolineras baratas en el País Vasco', '17': 'Gasolineras baratas en La Rioja', '18': 'Gasolineras baratas en Ceuta y Melilla',
  '19': 'Gasolineras baratas en Ceuta y Melilla'
};
// Nombre del tablero -> ID de Pinterest (cuenta gasolcitys; leídos con la conexión de Make el 29-nov-2026)
const TABLERO_ID = {
  'Gasolineras baratas en Andalucía': '284149126428949313', 'Gasolineras baratas en Aragón': '284149126428949318',
  'Gasolineras baratas en Asturias': '284149126428949321', 'Gasolineras baratas en Baleares': '284149126428949324',
  'Gasolineras baratas en Canarias': '284149126428949326', 'Gasolineras baratas en Cantabria': '284149126428949328',
  'Gasolineras baratas en Castilla y León': '284149126428949337', 'Gasolineras baratas en Castilla-La Mancha': '284149126428949332',
  'Gasolineras baratas en Cataluña': '284149126428949339', 'Gasolineras baratas en Ceuta y Melilla': '284149126428949367',
  'Gasolineras baratas en el País Vasco': '284149126428949356', 'Gasolineras baratas en Extremadura': '284149126428949342',
  'Gasolineras baratas en Galicia': '284149126428949345', 'Gasolineras baratas en la Comunidad Valenciana': '284149126428949340',
  'Gasolineras baratas en la Región de Murcia': '284149126428949350', 'Gasolineras baratas en La Rioja': '284149126428949362',
  'Gasolineras baratas en Madrid': '284149126428949346', 'Gasolineras baratas en Navarra': '284149126428949353'
};

const leerJSON = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const eur = v => v.toFixed(3).replace('.', ',');
const eur2 = v => v.toFixed(2).replace('.', ',');
const madrid = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, hora: +p.hour };
};
const diasEntre = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
const idDe = url => url.replace(/^\/precio-gasolina\/?/, '').replace(/\/$/, '').replace(/\//g, '-') || 'espana';

const estado = await leerJSON(F_ESTADO, { inicio: null, dia: null, ip: 0, im: 0, items: [] });
const hoy = madrid();
const toca = estado.dia !== hoy.dia && hoy.hora >= HORA_MIN;

if (process.argv[2] === '--toca') process.exit(toca ? 0 : 1);
if (process.argv[2] === '--feeds') { console.log(`${await escribirFeeds(estado.items, new Date().toISOString())} feeds reescritos`); process.exit(0); }

const [, , fDatos, dirImg] = process.argv;
if (!fDatos || !dirImg) { console.error('Uso: node scripts/build-pinterest.mjs <pin-datos.json> <dir-imagenes> [--forzar]'); process.exit(2); }
const forzar = process.argv.includes('--forzar');
if (!toca && !forzar) { console.log(`Pinterest: hoy (${hoy.dia}) ya está hecho o es antes de las ${HORA_MIN}:00`); process.exit(0); }

const datos = JSON.parse(await readFile(fDatos, 'utf8'));
if (datos.dia !== hoy.dia && !forzar) { console.log(`Pinterest: los datos oficiales son del ${datos.dia}, se espera a los de hoy`); process.exit(0); }

/* ---------- qué toca hoy: provincias y municipios por turnos ---------- */
const inicio = estado.inicio || datos.dia;
// el primer día salen todas las provincias, para que los 18 feeds tengan contenido al conectarlos
const ritmo = !estado.inicio ? { prov: 999, mun: 0 } : diasEntre(inicio, datos.dia) < ARRANQUE ? RITMO.arranque : RITMO.normal;
const provs = datos.lugares.filter(x => x.tipo !== 'municipio').sort((a, b) => a.url.localeCompare(b.url));
const munis = datos.lugares.filter(x => x.tipo === 'municipio').sort((a, b) => b.n - a.n || a.url.localeCompare(b.url));
const turno = (lista, desde, n) => Array.from({ length: Math.min(n, lista.length) }, (_, i) => lista[(desde + i) % lista.length]);
// si hoy ya se generó (repetición), se parte de los mismos contadores del día para no saltarse provincias
const mismoDia = estado.dia === datos.dia && estado.ip0 != null;
const ip0 = mismoDia ? estado.ip0 : estado.ip, im0 = mismoDia ? estado.im0 : estado.im;
const hoyToca = [...turno(provs, ip0, ritmo.prov), ...turno(munis, im0, ritmo.mun)];

/* ---------- formato y color de cada pin ---------- */
// Consejos de Pinterest (dic-2026): pines prácticos que ayuden a hacer algo en la vida real, 2:3 (1000×1500) y
// descripciones útiles. Por eso cada pin es una de tres piezas «guardables» (no un parte de precios del día):
//   ahorro   → dónde repostar más barato y cuánto ahorras
//   deposito → cuánto cuesta llenar el depósito (40/50/60 l) y cuánto ahorras al año
//   trucos   → 5 trucos para gastar menos, el primero con la gasolinera más barata del sitio
// y lleva uno de tres colores, para que el perfil no sea una fila de pines clónicos. La fecha va en pequeño.
// Desde dic-2026, tres piezas más visuales (con gráfico) para que el perfil sea más variado y aporte más información:
//   ranking     → top 5 de gasolineras más baratas, con lo que ahorras en cada una
//   tendencia   → cómo ha ido el precio los últimos 30 días (gráfico de líneas gasolina/diésel)
//   comparativa → puesto de la provincia en España (semáforo de 52) y cuánto cuesta el depósito aquí y allí
const FORMATOS = ['ahorro', 'deposito', 'trucos', 'ranking', 'tendencia', 'comparativa'];
const puede = (x, f) => f === 'ranking' ? (x.f.g95 || x.f.diesel).top?.length >= 3
  : f === 'tendencia' ? (x.hist || []).length >= 10 : f === 'comparativa' ? !!(x.pos && datos.es) : true;
const TEMAS = [
  { id: 'azul', bg: ['#2F6FD6', '#1F4F9C', '#1A4589'], tinta: '#FFFFFF', suave: '#CFE0FA', sub: '#C9D8F2', acento: '#FFC531', pie: '#0B2350', logo: '#FFFFFF', borde: null },
  { id: 'verde', bg: ['#169A78', '#0F6E58', '#0B5546'], tinta: '#FFFFFF', suave: '#D3F2E7', sub: '#BFE6D8', acento: '#FFC531', pie: '#06352C', logo: '#FFFFFF', borde: null },
  { id: 'crema', bg: ['#FFF6DD', '#FFEDBD', '#FFE29A'], tinta: '#0B2350', suave: '#7A5A12', sub: '#6B5A2E', acento: '#D2400F', pie: '#0B2350', logo: '#0B2350', borde: '#F1D58C' }
];
const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
function diseno(x, k) {
  const h = hash(x.url);
  const lista = FORMATOS.filter(f => puede(x, f));
  return { k, formato: lista[(h + k) % lista.length], tema: TEMAS[(hash(x.url + '·tema') + k) % TEMAS.length] };
}

/* ---------- textos del pin ---------- */
function quien(x) {
  if (x.tipo === 'municipio') return { corto: x.nombre, largo: x.capital && x.nombre === x.prov ? `${x.nombre} capital` : `${x.nombre} (${x.prov})`, sub: x.capital ? `Capital de provincia` : `Provincia de ${x.prov}` };
  if (x.tipo === 'provincia') return { corto: x.nombre, largo: `la provincia de ${x.nombre}`, sub: 'Toda la provincia' };
  if (x.tipo === 'comunidad') return { corto: x.nombre, largo: x.nombre, sub: 'Toda la comunidad' };
  return { corto: x.nombre, largo: x.nombre, sub: 'Ciudad autónoma' };
}
// consejos generales (el 1.º y el 5.º truco son siempre los de GasolCitys)
const TRUCOS = [
  ['Neumáticos a su presión', 'Con poca presión el coche gasta más', 'lleva los neumáticos a la presión correcta'],
  ['Conduce suave, en marcha larga', 'La conducción eficiente ahorra hasta un 15 % (IDAE)', 'conduce suave y en marchas largas'],
  ['Quita la baca y el peso extra', 'Más peso y más resistencia, más consumo', 'quita la baca y el peso que no uses'],
  ['Anticípate al tráfico', 'Acelerones y frenazos son gasolina tirada', 'anticípate al tráfico y evita acelerones'],
  ['Aire acondicionado, con cabeza', 'Ponerlo al máximo dispara el consumo', 'usa el aire acondicionado con moderación']
];
const trucosDe = k => [TRUCOS[k % TRUCOS.length], TRUCOS[(k + 2) % TRUCOS.length]];
const donde = (f, nombre) => `${f.est.marca} (${f.est.dir}${f.est.mun && f.est.mun !== nombre ? ', ' + f.est.mun : ''})`;
const corta = (s, n) => s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';

// datos de los formatos con gráfico
const MES_C = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaCorta = d => `${+d.slice(8, 10)} de ${MES_L[+d.slice(5, 7) - 1]}`;
const fechaMini = d => `${+d.slice(8, 10)} ${MES_C[+d.slice(5, 7) - 1]}`;
function ranking(x) { const fu = x.f.g95?.top?.length >= 3 ? 'g95' : 'diesel'; return { fu, F: x.f[fu] }; }
function tendencia(x) {
  const H = x.hist, fu = x.f.g95 ? 'g95' : 'diesel', i = fu === 'g95' ? 1 : 2;
  const v0 = H[0][i], v1 = H.at(-1)[i];
  return { fu, H, i, v0, v1, cambio: v1 - v0, d0: H[0][0], dias: diasEntre(H[0][0], H.at(-1)[0]) };
}

function textos(x, p) {
  const k = p.k;
  const q = quien(x), c = q.corto, g = x.f.g95, d = x.f.diesel, pr = g || d;
  const tipoP = g ? 'gasolina 95' : 'diésel';
  const dif = pr.avg - pr.min, ahorro50 = dif * 50, alAnio = ahorro50 * 24, horquilla = pr.max - pr.min;
  const fechaTxt = `Precios oficiales del ${datos.fecha}.`;
  let titulos, desc, alt;
  if (p.formato === 'deposito') {
    titulos = [`Cuánto cuesta llenar el depósito en ${c} (y cómo pagar menos)`, `Llenar el depósito en ${c}: cuánto cuesta y dónde sale más barato`];
    desc = `¿Cuánto cuesta llenar el depósito en ${q.largo}? 50 litros de ${tipoP} salen por ${eur2(pr.min * 50)} € en la gasolinera más barata, ${donde(pr, x.nombre)}, y por ${eur2(pr.avg * 50)} € a precio medio.` +
      (g && d ? ` Con diésel: ${eur2(d.min * 50)} € frente a ${eur2(d.avg * 50)} €.` : '') +
      (alAnio >= 10 ? ` Si llenas dos veces al mes, ahorras unos ${Math.round(alAnio)} € al año solo eligiendo dónde repostar.` : '') +
      ` Guárdalo para tu próximo viaje y compara las ${x.n} gasolineras de ${c} en GasolCitys. ${fechaTxt}`;
    alt = `Infografía: cuánto cuesta llenar el depósito de ${tipoP} en ${q.largo} con 40, 50 y 60 litros, en la gasolinera más barata y a precio medio.`;
  } else if (p.formato === 'trucos') {
    const [t3, t4] = trucosDe(k);
    titulos = [`5 trucos para ahorrar gasolina en ${c}`, `Cómo ahorrar gasolina en ${c}: 5 trucos que funcionan`];
    desc = `Trucos para ahorrar gasolina en ${q.largo}: 1) reposta en ${donde(pr, x.nombre)}, a ${eur(pr.min)} €/l, ${eur2(dif)} € menos por litro que la media; 2) compara antes de salir: entre gasolineras de ${c} hay hasta ${eur2(horquilla)} €/l de diferencia; 3) ${t3[2]}; 4) ${t4[2]}; 5) mira el semáforo de GasolCitys antes de repostar. Guarda este pin y ahorra en cada depósito. ${fechaTxt}`;
    alt = `Infografía con 5 trucos para ahorrar gasolina en ${q.largo}: dónde repostar más barato, comparar precios, ${t3[0].toLowerCase()}, ${t4[0].toLowerCase()} y el semáforo de GasolCitys.`;
  } else if (p.formato === 'ranking') {
    const R = ranking(x), F = R.F, tp = R.fu === 'g95' ? 'gasolina 95' : 'diésel';
    titulos = [`Las ${F.top.length} gasolineras más baratas de ${c} hoy`, `Top ${F.top.length}: gasolineras baratas en ${c}`, `Dónde echar ${tp} más barata en ${c}: top ${F.top.length}`];
    desc = `Top ${F.top.length} de gasolineras con la ${tp} más barata en ${q.largo}: ` + F.top.map((s, i) => `${i + 1}) ${s.marca}${s.mun && s.mun !== x.nombre ? ' en ' + s.mun : ''}, ${eur(s.p)} €/l`).join('; ') +
      `. La media está en ${eur(F.avg)} €/l: llenar 50 litros en la primera ahorra ${eur2((F.avg - F.top[0].p) * 50)} €. Guarda el pin y compara las ${x.n} gasolineras de ${c} en GasolCitys. ${fechaTxt}`;
    alt = `Ranking de las ${F.top.length} gasolineras con la ${tp} más barata de ${q.largo}, con su precio por litro y lo que se ahorra al llenar el depósito frente a la media.`;
  } else if (p.formato === 'tendencia') {
    const T = tendencia(x), cent = Math.round(Math.abs(T.cambio) * 100), tp = T.fu === 'g95' ? 'gasolina 95' : 'diésel';
    const verbo = cent < 1 ? 'se mantiene estable' : T.cambio < 0 ? `ha bajado ${cent} céntimos por litro` : `ha subido ${cent} céntimos por litro`;
    titulos = [`¿Sube o baja la gasolina en ${c}? Precio en los últimos ${T.dias} días`, `Precio de la gasolina en ${c}: ${cent < 1 ? 'estable' : T.cambio < 0 ? `baja ${cent} céntimos` : `sube ${cent} céntimos`} en un mes`];
    desc = `En ${q.largo}, la ${tp} ${verbo} en los últimos ${T.dias} días: de ${eur(T.v0)} €/l de media el ${fechaCorta(T.d0)} a ${eur(T.v1)} €/l hoy.` +
      (cent >= 1 ? ` Llenar 50 litros cuesta ${eur2(Math.abs(T.cambio) * 50)} € ${T.cambio < 0 ? 'menos' : 'más'} que hace un mes.` : '') +
      ` Consejo: compara siempre antes de repostar; hoy la más barata de ${c} está a ${eur(x.f[T.fu].min)} €/l. Mira la evolución y las ${x.n} gasolineras en GasolCitys. ${fechaTxt}`;
    alt = `Gráfico de líneas con la evolución del precio medio de la gasolina 95 y el diésel en ${q.largo} durante los últimos ${T.dias} días.`;
  } else if (p.formato === 'comparativa') {
    const es = datos.es, F = x.f.g95 || x.f.diesel, fu = x.f.g95 ? 'g95' : 'diesel', tp = fu === 'g95' ? 'gasolina 95' : 'diésel';
    const vsEs = F.avg - es[fu];
    titulos = [`¿Es cara la gasolina en ${c}? Puesto ${x.pos} de ${x.de} provincias`, `${c} frente al resto de España: precio de la gasolina hoy`];
    desc = `${q.largo[0].toUpperCase() + q.largo.slice(1)} ocupa hoy el puesto ${x.pos} de ${x.de} en precio de la ${tp} (1 es la más barata): ${eur(F.avg)} €/l de media, ${Math.abs(vsEs) < 0.0005 ? 'igual que' : `${(Math.abs(vsEs) * 100).toFixed(1).replace('.', ',')} céntimos ${vsEs < 0 ? 'menos' : 'más'} que`} la media de España (${eur(es[fu])} €/l).` +
      ` Llenar 50 litros cuesta ${eur2(F.min * 50)} € en la más barata de ${c} y ${eur2(F.max * 50)} € en la más cara: ${eur2((F.max - F.min) * 50)} € de diferencia por depósito. Compara las ${x.n} gasolineras en GasolCitys. ${fechaTxt}`;
    alt = `Infografía: puesto de ${q.largo} entre las ${x.de} provincias de España por precio de la ${tp}, con un semáforo de más barata a más cara, y lo que cuesta llenar 50 litros aquí y en el resto de España.`;
  } else {
    titulos = [`Dónde repostar más barato en ${c}: gasolineras baratas`, `Cómo pagar menos gasolina en ${c}`, `Gasolineras baratas en ${c}: dónde echar gasolina más barata`];
    const partes = [];
    if (g) partes.push(`la gasolina 95 más barata está a ${eur(g.min)} €/l en ${donde(g, x.nombre)}, frente a una media de ${eur(g.avg)} €/l`);
    if (d) partes.push(`el diésel más barato, a ${eur(d.min)} €/l (media ${eur(d.avg)} €/l)`);
    desc = `Gasolineras baratas en ${q.largo}: ${partes.join('; ')}.` +
      (ahorro50 >= 1 ? ` Llenar 50 litros en la más barata ahorra ${eur2(ahorro50)} € frente a la media.` : '') +
      ` Consejo: compara antes de salir, porque entre gasolineras de ${c} hay hasta ${eur2(horquilla)} €/l de diferencia. Mira las ${x.n} gasolineras en GasolCitys. ${fechaTxt}`;
    alt = `Infografía: dónde repostar más barato en ${q.largo}, con el precio de la gasolina 95 y el diésel en la gasolinera más barata y cuánto se ahorra al llenar el depósito.`;
  }
  let titulo = titulos[k % titulos.length];
  if (titulo.length > 100) titulo = titulos.reduce((a, b) => a.length <= b.length ? a : b);
  if (titulo.length > 100) titulo = `Gasolineras baratas en ${c}`;
  return { titulo, desc: corta(desc, 495), alt: corta(alt, 495) };
}

/* ---------- imagen ---------- */
// ancho aproximado de un texto en Poppins (en «em»), para ajustar tamaños y recortar
function ancho(s, peso = 800) {
  let w = 0;
  for (const c of s) {
    if (' .,:;·\'’|!'.includes(c)) w += 0.3;
    else if ('iljtfrI()-/'.includes(c)) w += 0.38;
    else if ('mwMW'.includes(c)) w += 0.92;
    else if (/[A-ZÁÉÍÓÚÑ¿]/.test(c)) w += 0.72;
    else if (/\d/.test(c)) w += 0.64;
    else w += 0.6;
  }
  return w * (peso >= 800 ? 1.04 : peso >= 700 ? 1 : 0.98);
}
function recorta(s, px, max, peso) {
  if (ancho(s, peso) * px <= max) return s;
  while (s.length > 3 && ancho(s + '…', peso) * px > max) s = s.slice(0, -1);
  return s.trimEnd().replace(/[,·-]$/, '') + '…';
}
// nombre del sitio: lo más grande que quepa, en una o dos líneas
function rotulo(nombre, max = 860, tope = 150) {
  for (let px = tope; px >= 96; px -= 6) if (ancho(nombre) * px <= max) return { px, lineas: [nombre] };
  const pal = nombre.split(/(?<=[\s-])/);
  let mejor = null;
  for (let i = 1; i < pal.length; i++) {
    const a = pal.slice(0, i).join('').trim(), b = pal.slice(i).join('').trim();
    const w = Math.max(ancho(a), ancho(b));
    if (!mejor || w < mejor.w) mejor = { w, lineas: [a, b] };
  }
  if (!mejor) mejor = { w: ancho(nombre), lineas: [nombre] };
  const px = Math.max(60, Math.min(Math.min(124, tope), Math.floor(max / mejor.w)));
  return { px, lineas: mejor.lineas.map(l => recorta(l, px, max, 800)) };
}
const LOGO = (x, y, h, color) => {
  const s = h / 440;
  return `<g transform="translate(${x} ${y}) scale(${s}) translate(-340 -180)"><path d="M640 382 L512 205 L393 360 A146 146 0 1 0 657 462" fill="none" stroke="${color}" stroke-width="46" stroke-linecap="round" stroke-linejoin="round"/><path fill="#22B866" d="M518 437 H560 V483 H518 A23 23 0 0 1 518 437 Z"/><rect fill="#FFC531" x="567" y="437" width="41" height="46"/><path fill="#FF515B" d="M615 437 H657 A23 23 0 0 1 657 483 H615 Z"/></g>`;
};
const caja = (x, y, w, h, t, rx = 36) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="#FFFFFF"${t.borde ? ` stroke="${t.borde}" stroke-width="3"` : ''}/>`;
function tarjeta(y, etiqueta, color, f, nombreSitio, t) {
  const est = recorta(`${f.est.marca} · ${f.est.dir}${f.est.mun && f.est.mun !== nombreSitio ? ', ' + f.est.mun : ''}`, 30, 750, 500);
  const dif = f.avg - f.min;
  const pill = dif >= 0.005 ? `${eur2(dif)} € menos que la media` : 'Al precio de la media';
  const pw = Math.round(ancho(pill, 700) * 26 + 44);
  return `<g>
  ${caja(70, y, 860, 300, t)}
  <circle cx="120" cy="${y + 60}" r="13" fill="${color}"/>
  <text x="146" y="${y + 72}" font-size="34" font-weight="700" fill="#5B6B88" letter-spacing="2">${esc(etiqueta)}</text>
  <rect x="${930 - 40 - pw}" y="${y + 32}" width="${pw}" height="54" rx="27" fill="#E3F7EC"/>
  <text x="${930 - 40 - pw / 2}" y="${y + 68}" font-size="26" font-weight="700" fill="#14824A" text-anchor="middle">${esc(pill)}</text>
  <text x="104" y="${y + 196}" font-size="124" font-weight="800" fill="#0B2350">${eur(f.min)}<tspan font-size="58" font-weight="700" dx="14">€/l</tspan></text>
  <text x="106" y="${y + 258}" font-size="30" font-weight="500" fill="#5B6B88">${esc(est)}</text>
</g>`;
}
// cabecera común: logo, sello del formato, antetítulo (1-2 líneas) y nombre del sitio; devuelve el SVG y dónde acaba
function cabecera(t, sello, antetitulo, nombre, tope) {
  const sw = Math.round(ancho(sello, 700) * 30 + 56);
  let s = `${LOGO(70, 66, 86, t.logo)}
<text x="150" y="124" font-size="46" font-weight="800" fill="${t.tinta}">GasolCitys</text>
<rect x="${930 - sw}" y="78" width="${sw}" height="60" rx="30" fill="${t.acento}"/>
<text x="${930 - sw / 2}" y="119" font-size="30" font-weight="700" fill="${t.acento === '#FFC531' ? '#0B2350' : '#FFFFFF'}" text-anchor="middle">${esc(sello)}</text>`;
  let y = 290 - (antetitulo.length - 1) * 62;
  for (const l of antetitulo) { s += `\n<text x="70" y="${y}" font-size="54" font-weight="700" fill="${t.suave}">${esc(l)}</text>`; y += 62; }
  y -= 52;
  const r = rotulo(nombre, 860, tope);
  s += r.lineas.map((l, i) => `\n<text x="70" y="${y + 40 + r.px * 0.82 + i * r.px * 1.02}" font-size="${r.px}" font-weight="800" fill="${t.tinta}">${esc(l)}</text>`).join('');
  y += 40 + r.px * 0.82 + (r.lineas.length - 1) * r.px * 1.02;
  return { s, y };
}
function svg(x, p) {
  const t = p.tema, q = quien(x);
  const g = x.f.g95, d = x.f.diesel, pr = g || d;
  const dif = pr.avg - pr.min, ahorro50 = dif * 50;
  let cuerpo = '';
  if (p.formato === 'deposito') {
    const h = cabecera(t, 'Calcula tu depósito', ['¿Cuánto cuesta llenar', 'el depósito en'], `${q.corto}?`, 132);
    cuerpo += h.s;
    let y = Math.max(h.y + 70, 570);
    const filas = [40, 50, 60];
    const alto = 96 + filas.length * 112;
    cuerpo += `\n${caja(70, y, 860, alto, t)}
<circle cx="120" cy="${y + 56}" r="13" fill="${g ? '#22B866' : '#FFC531'}"/>
<text x="146" y="${y + 68}" font-size="32" font-weight="700" fill="#5B6B88" letter-spacing="2">${g ? 'GASOLINA 95' : 'DIÉSEL'}</text>
<text x="890" y="${y + 66}" font-size="26" font-weight="700" fill="#5B6B88" text-anchor="end">${esc(recorta('En ' + pr.est.marca, 26, 380, 700))}</text>`;
    filas.forEach((l, i) => {
      const yf = y + 96 + i * 112;
      const ah = dif * l;
      cuerpo += `\n<line x1="100" y1="${yf}" x2="900" y2="${yf}" stroke="#E6ECF5" stroke-width="2"/>
<text x="104" y="${yf + 70}" font-size="40" font-weight="700" fill="#0B2350">${l} litros</text>
<text x="350" y="${yf + 62}" font-size="62" font-weight="800" fill="#0B2350">${eur2(pr.min * l)} €</text>
<text x="352" y="${yf + 96}" font-size="24" font-weight="500" fill="#8796B0">media: ${eur2(pr.avg * l)} €</text>
${ah >= 0.5 ? `<rect x="${890 - Math.round(ancho('−' + eur2(ah) + ' €', 700) * 30 + 36)}" y="${yf + 28}" width="${Math.round(ancho('−' + eur2(ah) + ' €', 700) * 30 + 36)}" height="52" rx="26" fill="#E3F7EC"/><text x="${890 - Math.round(ancho('−' + eur2(ah) + ' €', 700) * 30 + 36) / 2}" y="${yf + 64}" font-size="30" font-weight="700" fill="#14824A" text-anchor="middle">−${eur2(ah)} €</text>` : ''}`;
    });
    y += alto + 70;
    if (ahorro50 * 24 >= 10 && y + 110 < 1320) {
      cuerpo += `\n<text x="70" y="${y}" font-size="36" font-weight="500" fill="${t.sub}">Si llenas 50 l dos veces al mes, ahorras</text>
<text x="70" y="${y + 84}" font-size="80" font-weight="800" fill="${t.acento}">${Math.round(ahorro50 * 24)} € al año</text>`;
    } else if (d && g && y + 40 < 1320) {
      cuerpo += `\n<text x="70" y="${y}" font-size="36" font-weight="700" fill="${t.tinta}">Diésel, 50 l: <tspan fill="${t.acento}">${eur2(d.min * 50)} €</tspan> en la más barata</text>`;
    }
  } else if (p.formato === 'trucos') {
    const h = cabecera(t, 'Guía de ahorro', ['5 trucos para ahorrar', 'gasolina en'], q.corto, 132);
    cuerpo += h.s;
    const y0 = Math.max(h.y + 60, 590);
    const paso = Math.min(140, Math.floor((1312 - y0) / 5)), alto = paso - 16;
    const [t3, t4] = trucosDe(p.k);
    const lista = [
      [`Reposta en ${pr.est.marca}`, `${eur(pr.min)} €/l: ${eur2(dif)} € menos por litro que la media`],
      ['Compara antes de salir', `Hasta ${eur2(pr.max - pr.min)} €/l de diferencia en ${q.corto}`],
      [t3[0], t3[1]], [t4[0], t4[1]],
      ['Mira el semáforo de GasolCitys', 'Te dice si hoy es buen día para repostar']
    ];
    lista.forEach(([ti, su], i) => {
      const y = y0 + i * paso;
      cuerpo += `\n${caja(70, y, 860, alto, t, 30)}
<circle cx="132" cy="${y + alto / 2}" r="34" fill="${i === 0 ? '#22B866' : '#1F4F9C'}"/>
<text x="132" y="${y + alto / 2 + 15}" font-size="40" font-weight="800" fill="#FFFFFF" text-anchor="middle">${i + 1}</text>
<text x="196" y="${y + alto * 0.45}" font-size="38" font-weight="700" fill="#0B2350">${esc(recorta(ti, 38, 700, 700))}</text>
<text x="197" y="${y + alto * 0.45 + 42}" font-size="27" font-weight="500" fill="#5B6B88">${esc(recorta(su, 27, 700, 500))}</text>`;
    });
  } else if (p.formato === 'ranking') {
    const { fu, F } = ranking(x), top = F.top;
    const h = cabecera(t, `Top ${top.length} de hoy`, [`Las ${top.length} gasolineras`, 'más baratas de'], q.corto, 132);
    cuerpo += h.s;
    cuerpo += `\n<text x="72" y="${h.y + 64}" font-size="34" font-weight="500" fill="${t.sub}">${esc(recorta(`${fu === 'g95' ? 'Gasolina 95' : 'Diésel'} · media de hoy: ${eur(F.avg)} €/l`, 34, 860, 500))}</text>`;
    const y0 = Math.max(h.y + 100, 560);
    const paso = Math.min(146, Math.floor((1300 - y0) / top.length)), alto = paso - 14;
    const MED = ['#F5B800', '#9AA7B8', '#C9793A'], maxAh = Math.max(0.001, F.avg - top[0].p);
    top.forEach((s, i) => {
      const y = y0 + i * paso, ah = (F.avg - s.p) * 50;
      const lugar = s.dir + (s.mun && s.mun !== x.nombre ? ', ' + s.mun : '');
      const bw = Math.max(14, Math.round(Math.min(1, Math.max(0, F.avg - s.p) / maxAh) * 400));
      cuerpo += `\n${caja(70, y, 860, alto, t, 30)}
<circle cx="130" cy="${y + alto / 2}" r="36" fill="${MED[i] || '#1F4F9C'}"/>
<text x="130" y="${y + alto / 2 + 15}" font-size="40" font-weight="800" fill="#FFFFFF" text-anchor="middle">${i + 1}</text>
<text x="190" y="${y + Math.round(alto * 0.36)}" font-size="36" font-weight="700" fill="#0B2350">${esc(recorta(s.marca, 36, 420, 700))}</text>
<text x="191" y="${y + Math.round(alto * 0.36) + 34}" font-size="25" font-weight="500" fill="#5B6B88">${esc(recorta(lugar, 25, 420, 500))}</text>
<rect x="191" y="${y + alto - 28}" width="400" height="10" rx="5" fill="#EEF2F8"/>
<rect x="191" y="${y + alto - 28}" width="${bw}" height="10" rx="5" fill="#22B866"/>
<text x="890" y="${y + Math.round(alto * 0.5) + 4}" font-size="54" font-weight="800" fill="#0B2350" text-anchor="end">${eur(s.p)}<tspan font-size="28" font-weight="700" dx="6">€/l</tspan></text>
${ah >= 0.5 ? `<text x="890" y="${y + Math.round(alto * 0.5) + 42}" font-size="24" font-weight="700" fill="#14824A" text-anchor="end">−${eur2(ah)} € el depósito</text>` : ''}`;
    });
    const yN = y0 + top.length * paso + 20;
    if (yN < 1322) cuerpo += `\n<text x="72" y="${yN}" font-size="23" font-weight="500" fill="${t.sub}">Ahorro al llenar 50 litros frente al precio medio de ${esc(recorta(q.corto, 23, 300, 500))}</text>`;
  } else if (p.formato === 'tendencia') {
    const T = tendencia(x), cent = Math.round(Math.abs(T.cambio) * 100), baja = T.cambio < 0, est = cent < 1;
    const h = cabecera(t, T.dias >= 28 && T.dias <= 31 ? 'Último mes' : `Últimos ${T.dias} días`, ['¿Sube o baja la', 'gasolina en'], `${q.corto}?`, 132);
    cuerpo += h.s;
    const y = Math.max(h.y + 56, 540), alto = 1300 - y;
    const col = est ? '#1F4F9C' : baja ? '#14824A' : '#D0161F', fondo = est ? '#E6EEFB' : baja ? '#E3F7EC' : '#FDE6E6';
    const flecha = est ? `<path d="M118 ${y + 92} H162 M150 ${y + 80} L162 ${y + 92} L150 ${y + 104}" stroke="${col}" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<path d="M140 ${y + (baja ? 68 : 116)} V${y + (baja ? 116 : 68)} M122 ${y + (baja ? 98 : 86)} L140 ${y + (baja ? 116 : 68)} L158 ${y + (baja ? 98 : 86)}" stroke="${col}" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
    cuerpo += `\n${caja(70, y, 860, alto, t)}
<circle cx="140" cy="${y + 92}" r="46" fill="${fondo}"/>${flecha}
<text x="210" y="${y + 116}" font-size="72" font-weight="800" fill="${col}">${est ? 'Precio estable' : `${baja ? '−' : '+'}${cent} céntimos`}</text>
<text x="212" y="${y + 160}" font-size="27" font-weight="500" fill="#5B6B88">${esc(`por litro de ${T.fu === 'g95' ? 'gasolina 95' : 'diésel'} desde el ${fechaCorta(T.d0)}`)}</text>
${est ? '' : `<text x="212" y="${y + 200}" font-size="28" font-weight="700" fill="#0B2350">Llenar 50 l: <tspan fill="${col}">${eur2(Math.abs(T.cambio) * 50)} € ${baja ? 'menos' : 'más'}</tspan> que hace un mes</text>`}`;
    // gráfico
    const cx0 = 120, cx1 = 860, cy0 = y + 260, cy1 = y + alto - 110;
    const series = [[1, '#1F4F9C', 'Gasolina 95'], [2, '#F08C00', 'Diésel']].filter(([i]) => T.H.some(r => r[i]));
    const vals = T.H.flatMap(r => series.map(([i]) => r[i])).filter(Boolean);
    let lo = Math.min(...vals), hi = Math.max(...vals); const m = Math.max(0.01, (hi - lo) * 0.12); lo -= m; hi += m;
    const X = d => cx0 + diasEntre(T.d0, d) / Math.max(1, T.dias) * (cx1 - cx0), Y = v => cy1 - (v - lo) / (hi - lo) * (cy1 - cy0);
    for (let k = 0; k <= 3; k++) {
      const v = lo + (hi - lo) * k / 3, yy = Y(v).toFixed(1);
      cuerpo += `\n<line x1="${cx0}" y1="${yy}" x2="${cx1}" y2="${yy}" stroke="#E6ECF5" stroke-width="2"/><text x="${cx0}" y="${(Y(v) - 8).toFixed(1)}" font-size="20" font-weight="500" fill="#8796B0">${eur2(v)} €</text>`;
    }
    series.forEach(([i, c], n) => {
      const pts = T.H.filter(r => r[i]).map(r => [X(r[0]), Y(r[i])]);
      const d = pts.map((q2, j) => `${j ? 'L' : 'M'}${q2[0].toFixed(1)} ${q2[1].toFixed(1)}`).join(' ');
      if (n === 0) cuerpo += `\n<path d="${d} L${pts.at(-1)[0].toFixed(1)} ${cy1} L${pts[0][0].toFixed(1)} ${cy1} Z" fill="${c}" opacity="0.10"/>`;
      const [ux, uy] = pts.at(-1), ult = T.H.filter(r => r[i]).at(-1)[i];
      cuerpo += `\n<path d="${d}" fill="none" stroke="${c}" stroke-width="${n ? 6 : 8}" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="${ux.toFixed(1)}" cy="${uy.toFixed(1)}" r="11" fill="#FFFFFF" stroke="${c}" stroke-width="6"/>
<text x="${(ux - 4).toFixed(1)}" y="${(uy + (n ? 44 : -22)).toFixed(1)}" font-size="28" font-weight="800" fill="${c}" text-anchor="end">${eur(ult)}</text>`;
    });
    cuerpo += `\n<text x="${cx0}" y="${cy1 + 36}" font-size="22" font-weight="500" fill="#8796B0">${fechaMini(T.d0)}</text><text x="${cx1}" y="${cy1 + 36}" font-size="22" font-weight="700" fill="#5B6B88" text-anchor="end">hoy</text>`;
    let lx = cx0;
    for (const [, c, nom] of series) { cuerpo += `\n<rect x="${lx}" y="${cy1 + 60}" width="34" height="10" rx="5" fill="${c}"/><text x="${lx + 46}" y="${cy1 + 72}" font-size="24" font-weight="700" fill="#0B2350">${nom}</text>`; lx += 46 + Math.round(ancho(nom, 700) * 24) + 40; }
    cuerpo += `\n<text x="${cx1}" y="${cy1 + 72}" font-size="22" font-weight="500" fill="#8796B0" text-anchor="end">media diaria, €/l</text>`;
  } else if (p.formato === 'comparativa') {
    const es = datos.es, fu = x.f.g95 ? 'g95' : 'diesel', F = x.f[fu], tp = fu === 'g95' ? 'GASOLINA 95' : 'DIÉSEL';
    const h = cabecera(t, 'Comparador', ['¿Es cara la', 'gasolina en'], `${q.corto}?`, 132);
    cuerpo += h.s;
    let y = Math.max(h.y + 56, 540);
    const a1 = 270, n = x.de, x0 = 110, ww = 780, bw = ww / n, pos = x.pos - 1;
    const semaf = i => i < n / 3 ? '#22B866' : i < 2 * n / 3 ? '#FFC531' : '#FF515B';
    cuerpo += `\n${caja(70, y, 860, a1, t)}
<text x="${x0}" y="${y + 62}" font-size="28" font-weight="700" fill="#5B6B88" letter-spacing="2">PUESTO EN ESPAÑA · ${tp}</text>
<text x="${x0}" y="${y + 146}" font-size="88" font-weight="800" fill="#0B2350">${x.pos}.º<tspan font-size="38" font-weight="700" fill="#5B6B88" dx="14">de ${n} provincias</tspan></text>`;
    for (let i = 0; i < n; i++) {
      const xi = (x0 + i * bw).toFixed(1);
      cuerpo += i === pos ? `<rect x="${xi}" y="${y + 166}" width="${(bw - 3).toFixed(1)}" height="62" rx="4" fill="#0B2350"/>` : `<rect x="${xi}" y="${y + 180}" width="${(bw - 3).toFixed(1)}" height="34" rx="4" fill="${semaf(i)}" opacity="0.9"/>`;
    }
    cuerpo += `\n<text x="${x0}" y="${y + 252}" font-size="22" font-weight="500" fill="#8796B0">más barata</text><text x="${x0 + ww}" y="${y + 252}" font-size="22" font-weight="500" fill="#8796B0" text-anchor="end">más cara</text>`;
    y += a1 + 26;
    const filas = [['En la gasolinera más barata', F.min * 50, '#22B866'], [recorta(`Media de ${q.corto}`, 26, 760, 700), F.avg * 50, '#1F4F9C'], ['Media de España', es[fu] * 50, '#8796B0'], ['En la gasolinera más cara', F.max * 50, '#FF515B']];
    const fh = Math.min(84, Math.floor((1300 - y - 84 - 24) / filas.length)), a2 = 84 + filas.length * fh + 24;
    const lo = Math.min(...filas.map(f => f[1])), hi = Math.max(...filas.map(f => f[1])), dif = `${eur2((F.max - F.min) * 50)} € de diferencia`;
    const pw = Math.round(ancho(dif, 700) * 24 + 40);
    cuerpo += `\n${caja(70, y, 860, a2, t)}
<text x="${x0}" y="${y + 62}" font-size="28" font-weight="700" fill="#5B6B88" letter-spacing="2">LLENAR 50 LITROS</text>
<rect x="${890 - pw}" y="${y + 28}" width="${pw}" height="48" rx="24" fill="#FFF1D6"/><text x="${890 - pw / 2}" y="${y + 61}" font-size="24" font-weight="700" fill="#9A5B00" text-anchor="middle">${dif}</text>`;
    filas.forEach(([et, v, c], i) => {
      const ry = y + 84 + i * fh, w = Math.round(150 + (hi > lo ? (v - lo) / (hi - lo) : 1) * 470), bh = Math.max(16, Math.min(30, fh - 44));
      cuerpo += `\n<text x="${x0}" y="${ry + 26}" font-size="26" font-weight="700" fill="#0B2350">${esc(et)}</text>
<rect x="${x0}" y="${ry + 38}" width="${w}" height="${bh}" rx="${bh / 2}" fill="${c}"/>
<text x="${x0 + w + 16}" y="${ry + 38 + bh / 2 + 11}" font-size="32" font-weight="800" fill="#0B2350">${eur2(v)} €</text>`;
    });
  } else {
    const ante = [['Dónde repostar más barato en'], ['Cómo pagar menos gasolina en'], ['Gasolineras baratas en']][hash(x.url + datos.dia) % 3];
    const h = cabecera(t, 'Ahorra en cada depósito', ante, q.corto, 150);
    cuerpo += h.s;
    cuerpo += `\n<text x="72" y="${h.y + 72}" font-size="36" font-weight="500" fill="${t.sub}">${esc(recorta(`${q.sub} · ${x.n} gasolineras`, 36, 860, 500))}</text>`;
    const yc = Math.max(h.y + 110, 600);
    const cards = [];
    if (g) cards.push(['GASOLINA 95', '#22B866', g]);
    if (d) cards.push(['DIÉSEL', '#FFC531', d]);
    cuerpo += '\n' + cards.map((c, i) => tarjeta(yc + i * 330, c[0], c[1], c[2], x.nombre, t)).join('\n');
    const yFin = yc + cards.length * 330;
    if (ahorro50 >= 1 && yFin < 1290) cuerpo += `\n<text x="70" y="${yFin + 40}" font-size="38" font-weight="700" fill="${t.tinta}">Llenar 50 l aquí: <tspan fill="${t.acento}">${eur2(ahorro50)} € menos</tspan> que la media</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1500" viewBox="0 0 1000 1500" font-family="Poppins">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${t.bg[0]}"/><stop offset="0.55" stop-color="${t.bg[1]}"/><stop offset="1" stop-color="${t.bg[2]}"/></linearGradient></defs>
<rect width="1000" height="1500" fill="url(#bg)"/>
<circle cx="930" cy="140" r="260" fill="#FFFFFF" opacity="${t.id === 'crema' ? 0.35 : 0.05}"/>
${cuerpo}
<rect x="0" y="1330" width="1000" height="170" fill="${t.pie}"/>
<text x="70" y="1398" font-size="34" font-weight="500" fill="#C9D8F2">${esc(ancho(`Todas las gasolineras de ${q.corto}, al día`, 500) * 34 <= 860 ? `Todas las gasolineras de ${q.corto}, al día` : `Todas sus gasolineras, con el precio al día`)}</text>
<text x="70" y="1462" font-size="58" font-weight="800" fill="#FFC531">gasolcitys.com</text>
<text x="930" y="1458" font-size="22" font-weight="500" fill="#8FA6CC" text-anchor="end">${esc(recorta(`Precios del ${datos.fecha}`, 22, 350, 500))}</text>
</svg>`;
}

const req = createRequire(path.join(path.resolve(process.env.RESVG_DIR || '.'), 'noop.js'));
const { Resvg } = req('@resvg/resvg-js');
const fuentes = ['Poppins-Medium.ttf', 'Poppins-Bold.ttf', 'Poppins-ExtraBold.ttf'].map(f => path.join(fileURLToPath(FUENTES), f));
const pinta = s => new Resvg(s, { font: { fontFiles: fuentes, loadSystemFonts: false, defaultFontFamily: 'Poppins' }, fitTo: { mode: 'width', value: 1000 } }).render().asPng();

/* ---------- generar ---------- */
const carpeta = path.join(dirImg, datos.dia);
await mkdir(carpeta, { recursive: true });
const ahoraISO = new Date().toISOString();
const nuevos = [];
const semilla = diasEntre('2026-01-01', datos.dia);
hoyToca.forEach((x, i) => {
  const id = idDe(x.url);
  const p = diseno(x, semilla + i);
  const png = pinta(svg(x, p));
  nuevos.push({ x, id, png, formato: p.formato, tema: p.tema.id, ...textos(x, p) });
});
for (const n of nuevos) await writeFile(path.join(carpeta, n.id + '.png'), n.png);

const limite = new Date(Date.parse(datos.dia + 'T12:00:00Z') - (DIAS_FEED - 1) * 864e5).toISOString().slice(0, 10);
// si el mismo día se genera dos veces, las entradas que ya estaban se quedan tal cual (mismo guid = Pinterest no repite)
const previos = estado.items.filter(it => it.dia >= limite);
const yaEstan = new Set(previos.map(it => it.guid));
const items = [
  ...previos,
  ...nuevos.filter(n => !yaEstan.has(`pin-${datos.dia}-${n.id}`)).map(n => ({
    guid: `pin-${datos.dia}-${n.id}`, dia: datos.dia, fecha: ahoraISO, ccaa: n.x.ccaa, formato: n.formato, tema: n.tema, titulo: n.titulo, desc: n.desc, alt: n.alt,
    // la fecha hace único el enlace de cada día: Pinterest no publica una entrada del RSS con un enlace que ya publicó
    // (la página es la misma y su etiqueta canonical apunta a la URL limpia, así que no afecta al SEO)
    link: `${SITE}${n.x.url}?utm_source=pinterest&utm_medium=pin&utm_campaign=${n.id}&utm_content=${datos.dia}`,
    img: `${IMG_BASE}/${datos.dia}/${n.id}.png`, bytes: n.png.length
  }))
];

/* ---------- pines de hoy en JSON (de reserva para publicar por API) ---------- */
// El escenario de Make «Pinterest GasolCitys: pines del día» leía este archivo, pero está parado desde el 26-dic-2026: Pinterest
// rechaza la conexión de Make (401 InactiveConsumer) desde el 15-dic. Si se reactiva, congelar antes los feeds: saldrían pines dobles.
await mkdir(DIR_FEEDS, { recursive: true });
await writeFile(new URL('hoy.json', DIR_FEEDS), JSON.stringify({
  dia: datos.dia,
  pines: items.filter(it => it.dia === datos.dia).map(it => ({ tablero: TABLERO[it.ccaa] || '', tablero_id: TABLERO_ID[TABLERO[it.ccaa]] || '', comunidad: CCAA[it.ccaa][0], titulo: it.titulo.slice(0, 100), descripcion: it.desc.slice(0, 500), alt: (it.alt || it.titulo).slice(0, 500), enlace: it.link, imagen: it.img }))
}, null, 1));

const nFeeds = await escribirFeeds(items, ahoraISO);

estado.inicio = inicio;
estado.dia = datos.dia;
estado.ip0 = ip0;
estado.im0 = im0;
estado.ip = provs.length ? (ip0 + Math.min(ritmo.prov, provs.length)) % provs.length : 0;
estado.im = munis.length ? (im0 + ritmo.mun) % munis.length : 0;
estado.items = items;
await writeFile(F_ESTADO, JSON.stringify(estado, null, 1));
console.log(`Pinterest ${datos.dia}: ${nuevos.length} pines (${nuevos.filter(n => n.x.tipo !== 'municipio').length} provincias + ${nuevos.filter(n => n.x.tipo === 'municipio').length} municipios) · ${nFeeds} feeds · ${items.length} entradas en total`);

/* ---------- feeds por comunidad: Pinterest los lee a diario y publica las entradas nuevas en su tablero ---------- */
async function escribirFeeds(items, ahoraISO) {
await mkdir(DIR_FEEDS, { recursive: true });
const feeds = new Map();
for (const [id, [nombre, slugF]] of Object.entries(CCAA)) if (!feeds.has(slugF)) feeds.set(slugF, { nombre, ids: [] });
for (const [id, [, slugF]] of Object.entries(CCAA)) feeds.get(slugF).ids.push(id);
const rfc822 = iso => new Date(iso).toUTCString();
for (const [slugF, { nombre, ids }] of feeds) {
  const todos = items.filter(it => ids.includes(it.ccaa)).sort((a, b) => b.fecha.localeCompare(a.fecha) || a.guid.localeCompare(b.guid));
  const recientes = todos.filter(it => it.dia >= RSS_DESDE);
  // si aún no le ha tocado ninguno, el último generado: así el feed nunca está vacío
  const suyos = recientes.length ? recientes : todos.slice(0, 1);
  await writeFile(new URL(`${slugF}.xml`, DIR_FEEDS), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
<title>${esc(`Precio de la gasolina hoy en ${nombre} · GasolCitys`)}</title>
<link>${SITE}/precio-gasolina/</link>
<atom:link href="${SITE}/pinterest/${slugF}.xml" rel="self" type="application/rss+xml"/>
<description>${esc(`Las gasolineras más baratas de ${nombre}, cada día, con los precios oficiales del Ministerio.`)}</description>
<language>es-ES</language>
<lastBuildDate>${rfc822(ahoraISO)}</lastBuildDate>
${suyos.map(it => `<item>
  <title>${esc(it.titulo)}</title>
  <link>${esc(it.link)}</link>
  <guid isPermaLink="false">${esc(it.guid)}</guid>
  <pubDate>${rfc822(it.fecha)}</pubDate>
  <description>${esc(it.desc)}</description>
  <enclosure url="${esc(it.img)}" length="${it.bytes}" type="image/png"/>
  <media:content url="${esc(it.img)}" medium="image" type="image/png" width="1000" height="1500"/>
</item>`).join('\n')}
</channel>
</rss>
`);
}
return feeds.size;
}
