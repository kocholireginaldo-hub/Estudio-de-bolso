// Proxy opcional para o Gemini (Cloudflare Workers). NÃO faz parte do app publicado:
// cole este código em um Worker próprio. A chave do Google fica apenas no servidor.
//
// Variáveis do Worker (marque as duas primeiras como "Secret"):
//   GEMINI_KEY      chave da API do Gemini
//   ACCESS_TOKEN    senha longa criada por você; no app, vai no campo da chave do Gemini
//   ALLOWED_ORIGIN  endereço do seu app, sem caminho. Ex.: https://seuusuario.github.io
//
// No app (Configurações › IA): Proxy = https://seu-worker.workers.dev/v1beta

const UPSTREAM = 'https://generativelanguage.googleapis.com';
const MAX_BODY = 2 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || 'null',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type, x-goog-api-key',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const reply = (status, message) => new Response(JSON.stringify({ error: { message } }), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (!env.GEMINI_KEY || !env.ACCESS_TOKEN || !env.ALLOWED_ORIGIN) return reply(500, 'Proxy sem configuração: defina GEMINI_KEY, ACCESS_TOKEN e ALLOWED_ORIGIN.');
    if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) return reply(403, 'Origem não autorizada.');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!(await sameSecret(request.headers.get('x-goog-api-key') || '', env.ACCESS_TOKEN))) return reply(401, 'Senha do proxy incorreta.');

    const url = new URL(request.url);
    const list = request.method === 'GET' && url.pathname === '/v1beta/models';
    const generate = request.method === 'POST' && /^\/v1beta\/models\/gemini-[a-z0-9.-]+:generateContent$/.test(url.pathname);
    if (!list && !generate) return reply(404, 'Operação não permitida por este proxy.');

    let body;
    if (generate) {
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_BODY) return reply(413, 'Pedido grande demais.');
    }
    const upstream = await fetch(UPSTREAM + url.pathname + (list ? '?pageSize=1000' : ''), {
      method: request.method, body,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
    });
    return new Response(upstream.body, { status: upstream.status, headers: { ...cors, 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' } });
  },
};

/** Comparação em tempo constante, para a senha não ser descoberta medindo respostas. */
async function sameSecret(a, b) {
  const hash = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}
