// 決まったファイルだけを、合言葉つきで受け取る口。
//
// なぜあるか: 前はサーバーに「Cloudflare の全部のサイトを書き換えられる鍵」を
// 置いて、データが変わるたびにサイトごと出し直していた。サーバーに置くのを
// 「この一覧のファイルだけ書ける合言葉」に替えるための口。
//
//   読む:  GET /status.json など今までと同じ住所。保管庫(KV)にあればそれを返し、
//          無ければ・読めなければ、サイトと一緒に出した元のファイルを返す。
//   書く:  PUT /api/ingest/<ファイル名>   Authorization: Bearer <合言葉>
//
// 設定: KV のつなぎ名 SITE_DATA ／ 秘密の値 SITE_WRITE_KEY（未設定なら全部断る）

const MIN_KEY_LENGTH = 32;
const INGEST_PREFIX = '/api/ingest/';

/** JSON のファイル。listKey は、必ず配列で入っているはずの項目の名前。 */
export function jsonFile(maxBytes, listKey) {
  return { type: 'application/json', maxBytes, check: (text) => isJsonWithList(text, listKey) };
}

/** ページ(HTML)のファイル。 */
export function htmlFile(maxBytes) {
  return { type: 'text/html; charset=utf-8', maxBytes, check: isWholeHtml };
}

function isJsonWithList(text, listKey) {
  try {
    const data = JSON.parse(text);
    return data !== null && typeof data === 'object' && Array.isArray(data[listKey]);
  } catch {
    return false;
  }
}

function isWholeHtml(text) {
  return /^\s*<!doctype html/i.test(text) && /<\/html>\s*$/i.test(text);
}

/** 住所 → ファイル名。ページは「.html なし」の住所で開かれる。 */
export function fileForPath(files, pathname) {
  const name = pathname.slice(1);
  if (Object.hasOwn(files, name)) return name.endsWith('.html') ? null : name;
  const page = `${name}.html`;
  return Object.hasOwn(files, page) ? page : null;
}

export function createPort({ files, extraHeaders = {} }) {
  return async function onRequest(context) {
    const { pathname } = new URL(context.request.url);
    if (pathname.startsWith(INGEST_PREFIX)) {
      return write(context, files, pathname.slice(INGEST_PREFIX.length));
    }
    const name = fileForPath(files, pathname);
    return name ? read(context, name, files[name], extraHeaders) : context.next();
  };
}

async function read({ request, env, next }, name, file, extraHeaders) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();
  let stored = null;
  try {
    stored = await env.SITE_DATA.getWithMetadata(name, 'arrayBuffer');
  } catch (e) {
    console.error(`SITE_DATA を読めない(${name}): ${e.message}`);
  }
  if (!stored?.value || !stored.metadata?.etag) return next();

  const etag = `"${stored.metadata.etag}"`;
  // サイトのファイルに Cloudflare が付ける物と同じ見え方にそろえる
  const headers = new Headers({
    'content-type': file.type,
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=0, must-revalidate',
    etag,
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  if (matchesEtag(request.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : stored.value, { headers });
}

function matchesEtag(header, etag) {
  if (!header) return false;
  return header.split(',').some((v) => v.trim().replace(/^W\//, '') === etag);
}

async function write({ request, env }, files, name) {
  if (request.method !== 'PUT') return reply(405, 'PUT だけ受け付けます', { allow: 'PUT' });

  const key = (env.SITE_WRITE_KEY ?? '').trim();
  if (!env.SITE_DATA) return reply(503, '保管庫 SITE_DATA がつながっていません');
  if (key.length < MIN_KEY_LENGTH) return reply(503, '合言葉 SITE_WRITE_KEY が入っていません');
  // 合言葉を先に見る。違う人には、どのファイルがあるかも教えない
  if (!(await sameKey(bearer(request), key))) return reply(401, '合言葉が違います');

  if (!Object.hasOwn(files, name)) return reply(404, 'このファイルは受け取れません');
  const file = files[name];

  const body = await readUpTo(request, file.maxBytes);
  if (!body) return reply(413, `大きすぎます(上限 ${file.maxBytes} バイト)`);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return reply(422, '文字の形が正しくありません');
  }
  if (!file.check(text)) return reply(422, '中身の形が正しくありません');

  const etag = await sha256Hex(body);
  await env.SITE_DATA.put(name, body, {
    metadata: { etag, size: body.byteLength, updatedAt: new Date().toISOString() },
  });
  return reply(200, 'saved');
}

function reply(status, message, headers = {}) {
  return Response.json(
    { ok: status === 200, message },
    { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } },
  );
}

function bearer(request) {
  return /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
}

// 長さや途中までの一致が時間に出ないよう、同じ長さに直してから全部比べる
async function sameKey(given, expected) {
  const [a, b] = await Promise.all([given, expected].map(sha256));
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function sha256(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function sha256Hex(bytes) {
  return [...(await sha256(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 名乗った大きさを信じず、読みながら数える。上限を超えたら null
async function readUpTo(request, maxBytes) {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return null;
  if (!request.body) return new Uint8Array(0);
  const chunks = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return all;
}
