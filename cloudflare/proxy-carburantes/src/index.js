// Proxy mínimo hacia la API de carburantes del Ministerio.
//
// Por qué existe: energia.serviciosmin.gob.es no acepta conexiones desde los
// runners de GitHub Actions (EE. UU.), pero sí desde España. Este Worker se
// ejecuta en un centro de datos de Cloudflare cercano a Madrid (ver
// [placement] en wrangler.toml) y reenvía la respuesta tal cual, sin procesarla.
//
// Rutas:
//   GET /       -> JSON crudo de EstacionesTerrestres (lo que descarga el workflow)
//   GET /diag   -> desde dónde se ejecuta el Worker y qué responde el Ministerio
//
// Solo pide una URL fija, así que no es un proxy abierto. Si se define el
// secret PROXY_TOKEN, exige la cabecera "x-proxy-token" con ese valor.

const UPSTREAM =
  'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/';

export default {
  async fetch(request, env) {
    if (request.method !== 'GET') {
      return new Response('Método no permitido', { status: 405 });
    }
    if (env.PROXY_TOKEN && request.headers.get('x-proxy-token') !== env.PROXY_TOKEN) {
      return new Response('No autorizado', { status: 401 });
    }

    const url = new URL(request.url);
    if (url.pathname === '/diag') return diag(request);
    if (url.pathname !== '/') return new Response('No encontrado', { status: 404 });

    const upstream = await fetch(UPSTREAM, {
      headers: { accept: 'application/json', 'user-agent': 'ruta-ahorro-proxy' },
    });
    // Se pasa el cuerpo en streaming: no se lee ni se parsea aquí (12 MB).
    const headers = new Headers({
      'content-type': upstream.headers.get('content-type') || 'application/json',
      'cache-control': 'no-store',
      'x-upstream-status': String(upstream.status),
    });
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};

async function diag(request) {
  const out = {
    entrada: request.cf && request.cf.colo, // centro de datos donde entró la petición
    placement: request.headers.get('cf-placement'),
  };
  // Centro de datos desde el que sale el Worker (= donde se ejecuta realmente).
  try {
    const trace = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace')).text();
    out.ejecucion = Object.fromEntries(
      trace.trim().split('\n').map((l) => l.split('=')).filter(([k]) => ['colo', 'loc', 'ip'].includes(k)),
    );
  } catch (e) {
    out.ejecucion = String(e);
  }
  const t0 = Date.now();
  try {
    const r = await fetch(UPSTREAM, { method: 'GET', headers: { range: 'bytes=0-199' } });
    const muestra = (await r.text()).slice(0, 200);
    out.ministerio = { status: r.status, ms: Date.now() - t0, muestra };
  } catch (e) {
    out.ministerio = { error: String(e), ms: Date.now() - t0 };
  }
  return Response.json(out, { headers: { 'cache-control': 'no-store' } });
}
