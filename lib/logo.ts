// Project logo from a site address: reads the page's icon links, best one
// first, and returns the image. Only admins can set the address.

const MAX = 512 * 1024;
const get = (url: string | URL) => fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BoringCMS)' } });

async function limited(res: Response): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as any) {
    size += chunk.length;
    if (size > MAX) throw new Error('The file is larger than 512 KB.');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

const mimeOf = (res: Response) => (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

// Icon links of a page, best first: touch icons are made for tiles, SVG scales.
export function iconLinks(html: string, base: string): string[] {
  const found: { url: string; score: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const attr = (name: string) => { const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? m[1] ?? m[2] ?? m[3] : ''; };
    const rel = attr('rel').toLowerCase();
    const href = attr('href').replaceAll('&amp;', '&');
    if (!href || !/\bicon\b|apple-touch-icon/.test(rel) || rel.includes('mask-icon')) continue;
    const size = Number.parseInt(attr('sizes'), 10) || 0;
    try {
      found.push({ url: new URL(href, base).href, score: rel.includes('apple-touch') ? 1000 : /\.svg(\?|$)|svg/i.test(href + attr('type')) ? 900 : Math.min(size, 512) });
    } catch {}
  }
  return found.sort((a, b) => b.score - a.score).map((f) => f.url);
}

export async function fetchLogo(address: string): Promise<{ mime: string; body: Buffer }> {
  const res = await get(address);
  if (!res.ok) throw new Error(`The site answered ${res.status}.`);
  if (mimeOf(res).startsWith('image/')) return { mime: mimeOf(res), body: await limited(res) };
  const links = iconLinks((await limited(res)).toString('utf8'), res.url);
  for (const url of [...links.slice(0, 4), new URL('/favicon.ico', res.url).href]) {
    if (!/^https?:/.test(url)) continue;
    try {
      const img = await get(url);
      if (!img.ok || !mimeOf(img).startsWith('image/')) continue;
      const body = await limited(img);
      if (body.length) return { mime: mimeOf(img), body };
    } catch {}
  }
  throw new Error('No logo found on that site.');
}
