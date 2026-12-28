// Tiny hand-written router for node:http. No Express, no dependencies.

export class Router {
  routes: Map<string, any[]>;

  constructor() {
    this.routes = new Map(); // method -> [{ pattern: RegExp, keys: string[], handler }]
  }

  add(method, path, handler) {
    const keys = [];
    const pattern = new RegExp(
      '^' +
        path
          .split('/')
          .map((seg) => {
            if (seg.startsWith(':')) {
              keys.push(seg.slice(1));
              return '([^/]+)';
            }
            return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          })
          .join('/') +
        '/?$',
    );
    let list = this.routes.get(method);
    if (!list) this.routes.set(method, (list = []));
    list.push({ pattern, keys, handler });
  }

  get(path, handler) {
    this.add('GET', path, handler);
  }

  post(path, handler) {
    this.add('POST', path, handler);
  }

  // HEAD runs the GET handler; node:http drops the body and keeps headers.
  match(method, pathname) {
    const list = this.routes.get(method === 'HEAD' ? 'GET' : method);
    if (!list) return null;
    for (const route of list) {
      const m = route.pattern.exec(pathname);
      if (!m) continue;
      const params = {};
      try {
        route.keys.forEach((key, i) => {
          params[key] = decodeURIComponent(m[i + 1]);
        });
      } catch {
        return null; // Malformed percent-encoding is a client error, not a crash.
      }
      return { handler: route.handler, params };
    }
    return null;
  }
}

export async function readBody(req, { limit = 1024 * 1024 } = {}) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const err: any = new Error('Request body too large');
      err.code = 'body_too_large';
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readFormBody(req) {
  const raw = await readBody(req);
  const params = new URLSearchParams(raw);
  const out: any = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    out[key] = values.length > 1 ? values : values[0];
  }
  return out;
}

export function parseCookies(req): Record<string, string> {
  const header = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value; // Malformed cookie: keep raw, signature checks reject it.
    }
  }
  return out;
}

export function setCookie(res, name, value, { maxAgeSeconds, httpOnly = true, secure = false }: { maxAgeSeconds?: number; httpOnly?: boolean; secure?: boolean } = {}) {
  let cookie = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax`;
  if (httpOnly) cookie += '; HttpOnly';
  if (secure) cookie += '; Secure';
  if (typeof maxAgeSeconds === 'number') cookie += `; Max-Age=${maxAgeSeconds}`;
  const prev = res.getHeader('Set-Cookie');
  if (prev) {
    res.setHeader('Set-Cookie', Array.isArray(prev) ? [...prev, cookie] : [prev, cookie]);
  } else {
    res.setHeader('Set-Cookie', cookie);
  }
}

export function clearCookie(res, name) {
  setCookie(res, name, '', { maxAgeSeconds: 0 });
}
