// Descarga los precios oficiales de todas las gasolineras de España en el formato del Ministerio.
//
// Uso: node scripts/oficial.mjs salida.json
//
// 1) Del Ministerio (dirección nueva y antigua).
// 2) Si no responde (desde el 09/12/2026 no contesta a los servidores de GitHub), de la copia de respaldo de
//    GasolCitys (gasolcitys/precios, que la toma del Geoportal del Ministerio cada ~40 minutos), solo si es de hoy.
//    A la copia le faltan provincia, comunidad y municipio: se completan con data/estaciones-base.json.
// Sale con error (código 1) si no hay datos de hoy de ninguna de las dos fuentes, para no publicar precios viejos.
import { readFile, writeFile } from 'node:fs/promises';

const salida = process.argv[2];
if (!salida) { console.error('Falta la ruta de salida'); process.exit(2); }

const MINISTERIO = [
  'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/',
  'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/'
];
const COPIAS = ['https://gasolcitys.github.io/precios/', 'https://raw.githubusercontent.com/gasolcitys/precios/datos/', 'https://cdn.jsdelivr.net/gh/gasolcitys/precios@datos/'];

const hoyMadrid = () => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
const conTiempo = (ms) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); return { signal: c.signal, fin: () => clearTimeout(t) }; };
async function json(url, ms) {
  const { signal, fin } = conTiempo(ms);
  try { const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'GasolCitys/1.0 (+https://gasolcitys.com)' }, signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { fin(); }
}

async function delMinisterio() {
  for (const url of MINISTERIO) {
    for (let i = 0; i < 2; i++) {
      try {
        const j = await json(url, 90000);
        if (j && Array.isArray(j.ListaEESSPrecio) && j.ListaEESSPrecio.length > 5000) return j;
        throw new Error('respuesta incompleta');
      } catch (e) { console.warn('Ministerio', new URL(url).host, 'intento', i + 1, ':', e.message); }
    }
  }
  return null;
}

const nz = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const coma = v => String(v).replace('.', ',');

async function deLaCopia() {
  const B = JSON.parse(await readFile(new URL('../data/estaciones-base.json', import.meta.url), 'utf8'));
  const campo = {}; B.campos.forEach(k => { campo[nz(k.slice(7))] = k; }); // «gasolina 95 e5» → «Precio Gasolina 95 E5»
  const hoy = hoyMadrid(), L = []; let fecha = '';
  const ccs = Object.keys(B.prov).sort();
  for (const cc of ccs) {
    let j = null, err = null;
    for (const b of COPIAS) { try { j = await json(b + 'espejo-' + cc + '.json?t=' + Date.now(), 30000); break; } catch (e) { err = e; } }
    if (!j) throw new Error('copia de la provincia ' + cc + ': ' + (err && err.message));
    const f = String(j.fecha || '');
    if (f.slice(0, 10) !== hoy) throw new Error('la copia de la provincia ' + cc + ' no es de hoy (' + f + ')');
    if (f > fecha) fecha = f;
    const [provN, ccaa] = B.prov[cc];
    for (const x of j.s || []) {
      const id = String(x[0]), conocida = B.est[id];
      const idMun = (conocida && conocida[0]) || B.loc[cc + '|' + nz(x[4])] || ('X' + cc + nz(x[4]).replace(/[^a-z0-9]+/g, ''));
      const m = B.mun[idMun];
      const e = {
        'C.P.': x[3] || '', 'Dirección': x[2] || '', Horario: x[7] || '', Latitud: coma(x[5]), Localidad: x[4] || (m ? m[0] : ''),
        'Longitud (WGS84)': coma(x[6]), Margen: '', Municipio: m ? m[0] : (x[4] || ''), Provincia: provN, Remisión: '', 'Rótulo': x[1] || '',
        'Tipo Venta': x[8] || 'P', IDEESS: id, IDMunicipio: idMun, IDProvincia: cc, IDCCAA: ccaa
      };
      B.campos.forEach(k => { e[k] = ''; });
      (j.f || []).forEach((k, i) => { const v = x[9] && x[9][i], c = campo[nz(k)]; if (c && v > 0) e[c] = coma((v / 1000).toFixed(3)); });
      L.push(e);
    }
  }
  if (L.length < 5000) throw new Error('la copia solo tiene ' + L.length + ' gasolineras');
  return { Fecha: fecha.length === 16 ? fecha + ':00' : fecha, ListaEESSPrecio: L, Nota: 'Copia de respaldo (Geoportal del Ministerio)', ResultadoConsulta: 'OK' };
}

let datos = process.env.SOLO_COPIA === '1' ? null : await delMinisterio(), fuente = 'Ministerio';
if (!datos) {
  try { datos = await deLaCopia(); fuente = 'copia de respaldo'; }
  catch (e) { console.error('Sin precios de hoy:', e.message); process.exit(1); }
}
await writeFile(salida, JSON.stringify(datos));
console.log(`Precios oficiales (${fuente}): ${datos.ListaEESSPrecio.length} gasolineras · ${datos.Fecha}`);
