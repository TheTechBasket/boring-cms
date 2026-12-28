import { addTotals, emptyTotals, percentile } from './stats.ts';
import { createHash } from 'node:crypto';
// Server-rendered HTML, as plain template strings. No framework, no build step.

import { readFileSync, statSync } from 'node:fs';
import { entryLabel, entryState, entryVersion, isoUtc, mapMaxKeys, postDate, REVISIONS_KEEP } from './content.ts';

// Runs before first paint. Its hash is the only inline script the CSP allows, so
// HTML injected through stored content (markdown preview) cannot execute.
const THEME_SCRIPT = `try{var d=document.documentElement;if(localStorage.theme==='dark')d.classList.add('dark');var c=localStorage.nav==='collapsed';if(innerWidth<768)c=true;if(c)d.classList.add('nav-collapsed')}catch(e){}`;
export const ADMIN_CSP = `script-src 'self' 'sha256-${createHash('sha256').update(THEME_SCRIPT).digest('base64')}'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`;

export const APP_NAME = 'Boring CMS';

// Brand mark: 2x2 grid, one blue square. Squares follow the text color; the
// favicon flips with the browser's color scheme.
const BRAND_MARK = `<svg class="nav-brand-mark shrink-0" viewBox="4 4 56 56" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M6 6h24v24H6zM34 6h24v24H34zM6 34h24v24H6z"/><path fill="#2f6bff" d="M34 34h24v24H34z"/></svg>`;
const BRAND_FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 4 56 56"><style>path{fill:#1b1c1a}@media(prefers-color-scheme:dark){path{fill:#f4f6f5}}</style><path d="M6 6h24v24H6zM34 6h24v24H34zM6 34h24v24H6z"/><path d="M34 34h24v24H34z" style="fill:#2f6bff"/></svg>`;
export const APP_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// Cache-busting version per static asset: file mtime at process start.
// Deploys rewrite the files, restart the process, and the query string
// changes, so serveStatic can send long immutable cache headers.
function assetVersion(rel: string): string {
  try {
    return Math.round(statSync(new URL(`../public/${rel}`, import.meta.url)).mtimeMs).toString(36);
  } catch {
    return APP_VERSION;
  }
}
const ADMIN_CSS_V = assetVersion('admin.css');
const ADMIN_JS_V = assetVersion('admin.js');

const MARKED_V = assetVersion('vendor/marked.esm.js');
const MARKED_SRC = `/public/vendor/marked.esm.js?v=${MARKED_V}`;

// Inline Carbon icons (allsvgicons MCP, carbon:*).
const ICONS: Record<string, string> = {
  settings: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M27 16.76v-1.53l1.92-1.68A2 2 0 0 0 29.3 11l-2.36-4a2 2 0 0 0-1.73-1a2 2 0 0 0-.64.1l-2.43.82a11 11 0 0 0-1.31-.75l-.51-2.52a2 2 0 0 0-2-1.61h-4.68a2 2 0 0 0-2 1.61l-.51 2.52a11.5 11.5 0 0 0-1.32.75l-2.38-.86A2 2 0 0 0 6.79 6a2 2 0 0 0-1.73 1L2.7 11a2 2 0 0 0 .41 2.51L5 15.24v1.53l-1.89 1.68A2 2 0 0 0 2.7 21l2.36 4a2 2 0 0 0 1.73 1a2 2 0 0 0 .64-.1l2.43-.82a11 11 0 0 0 1.31.75l.51 2.52a2 2 0 0 0 2 1.61h4.72a2 2 0 0 0 2-1.61l.51-2.52a11.5 11.5 0 0 0 1.32-.75l2.42.82a2 2 0 0 0 .64.1a2 2 0 0 0 1.73-1l2.28-4a2 2 0 0 0-.41-2.51ZM25.21 24l-3.43-1.16a8.9 8.9 0 0 1-2.71 1.57L18.36 28h-4.72l-.71-3.55a9.4 9.4 0 0 1-2.7-1.57L6.79 24l-2.36-4l2.72-2.4a8.9 8.9 0 0 1 0-3.13L4.43 12l2.36-4l3.43 1.16a8.9 8.9 0 0 1 2.71-1.57L13.64 4h4.72l.71 3.55a9.4 9.4 0 0 1 2.7 1.57L25.21 8l2.36 4l-2.72 2.4a8.9 8.9 0 0 1 0 3.13L27.57 20Z"/><path fill="currentColor" d="M16 22a6 6 0 1 1 6-6a5.94 5.94 0 0 1-6 6m0-10a3.91 3.91 0 0 0-4 4a3.91 3.91 0 0 0 4 4a3.91 3.91 0 0 0 4-4a3.91 3.91 0 0 0-4-4"/></svg>`,
  folder: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="m11.17 6l3.42 3.41l.58.59H28v16H4V6zm0-2H4a2 2 0 0 0-2 2v20a2 2 0 0 0 2 2h24a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2H16l-3.41-3.41A2 2 0 0 0 11.17 4"/></svg>`,
  menu: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M4 6h24v2H4zm0 18h24v2H4zm0-12h24v2H4zm0 6h24v2H4z"/></svg>`,
  user: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M16 4a5 5 0 1 1-5 5a5 5 0 0 1 5-5m0-2a7 7 0 1 0 7 7a7 7 0 0 0-7-7m10 28h-2v-5a5 5 0 0 0-5-5h-6a5 5 0 0 0-5 5v5H6v-5a7 7 0 0 1 7-7h6a7 7 0 0 1 7 7Z"/></svg>`,
  moon: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M13.503 5.414a15.076 15.076 0 0 0 11.593 18.194a11.1 11.1 0 0 1-7.975 3.39c-.138 0-.278.005-.418 0a11.094 11.094 0 0 1-3.2-21.584M14.98 3a1 1 0 0 0-.175.016a13.096 13.096 0 0 0 1.825 25.981c.164.006.328 0 .49 0a13.07 13.07 0 0 0 10.703-5.555a1.01 1.01 0 0 0-.783-1.565A13.08 13.08 0 0 1 15.89 4.38A1.015 1.015 0 0 0 14.98 3"/></svg>`,
  calendar: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M26 4h-4V2h-2v2h-8V2h-2v2H6c-1.1 0-2 .9-2 2v20c0 1.1.9 2 2 2h20c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2m0 22H6V12h20zm0-16H6V6h4v2h2V6h8v2h2V6h4z"/></svg>`,
  gallery: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M19 14a3 3 0 1 0-3-3a3 3 0 0 0 3 3m0-4a1 1 0 1 1-1 1a1 1 0 0 1 1-1"/><path fill="currentColor" d="M26 4H6a2 2 0 0 0-2 2v20a2 2 0 0 0 2 2h20a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2m0 22H6v-6l5-5l5.59 5.59a2 2 0 0 0 2.82 0L21 19l5 5Zm0-4.83l-3.59-3.59a2 2 0 0 0-2.82 0L18 19.17l-5.59-5.59a2 2 0 0 0-2.82 0L6 17.17V6h20Z"/></svg>`,
  key: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M21 2a8.998 8.998 0 0 0-8.612 11.612L2 24v6h6l10.388-10.388A9 9 0 1 0 21 2m0 16a7 7 0 0 1-2.032-.302l-1.147-.348l-.847.847l-3.181 3.181L12.414 20L11 21.414l1.379 1.379l-1.586 1.586L9.414 23L8 24.414l1.379 1.379L7.172 28H4v-3.172l9.802-9.802l.848-.847l-.348-1.147A7 7 0 1 1 21 18"/><circle cx="22" cy="10" r="2" fill="currentColor"/></svg>`,
  x: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M17.414 16L24 9.414L22.586 8L16 14.586L9.414 8L8 9.414L14.586 16L8 22.586L9.414 24L16 17.414L22.586 24L24 22.586z"/></svg>`,
  logout: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M6 30h12a2 2 0 0 0 2-2v-3h-2v3H6V4h12v3h2V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v24a2 2 0 0 0 2 2"/><path fill="currentColor" d="M20.586 20.586L24.172 17H10v-2h14.172l-3.586-3.586L22 10l6 6l-6 6z"/></svg>`,
  sun: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M15 2h2v5h-2zm6.688 6.9l3.506-3.506l1.414 1.414l-3.506 3.506zM25 15h5v2h-5zm-3.312 8.1l1.414-1.413l3.506 3.506l-1.414 1.414zM15 25h2v5h-2zm-9.606.192L8.9 21.686l1.414 1.414l-3.505 3.506zM2 15h5v2H2zm3.395-8.192l1.414-1.414L10.315 8.9L8.9 10.314zM16 12a4 4 0 1 1-4 4a4.005 4.005 0 0 1 4-4m0-2a6 6 0 1 0 6 6a6 6 0 0 0-6-6"/></svg>`,
  document: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="m25.7 9.3l-7-7c-.2-.2-.4-.3-.7-.3H8c-1.1 0-2 .9-2 2v24c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V10c0-.3-.1-.5-.3-.7M18 4.4l5.6 5.6H18zM24 28H8V4h8v6c0 1.1.9 2 2 2h6z"/><path fill="currentColor" d="M10 22h12v2H10zm0-6h12v2H10z"/></svg>`,
  up: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M10 6v2h12.59L6 24.59L7.41 26L24 9.41V22h2V6z"/></svg>`,
  down: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M10 26v-2h12.59L6 7.41L7.41 6L24 22.59V10h2v16z"/></svg>`,
  chart: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M20 18h2v2h-2zm8-2h2v2h-2zM14 6h2v2h-2zm2 16h-4v-6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h6v4a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2M4 22v-6h6v6Zm8 6v-4h4v4Zm16 2h-4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2m-4-6v4h4v-4Zm4-22h-6a2 2 0 0 0-2 2v6h-2a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-2h6a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2M18 14v-2h2v2Zm4-4V4h6v6ZM8 10H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2M4 4v4h4V4Z"/></svg>`,
  list: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M10 6h18v2H10zm0 18h18v2H10zm0-9h18v2H10zm-6 0h2v2H4zm0-9h2v2H4zm0 18h2v2H4z"/></svg>`,
  download: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M26 24v4H6v-4H4v4a2 2 0 0 0 2 2h20a2 2 0 0 0 2-2v-4Zm0-10l-1.41-1.41L17 20.17V2h-2v18.17l-7.59-7.58L6 14l10 10z"/></svg>`,
  transfer: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M5 25v-9.172l-3.586 3.586L0 18l6-6l6 6l-1.414 1.414L7 15.828V25h12v2H7a2 2 0 0 1-2-2m19-3h4a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2m4 6v-4h-4.001L24 28ZM27 6v9.172l3.586-3.586L32 13l-6 6l-6-6l1.414-1.414L25 15.172V6H13V4h12a2 2 0 0 1 2 2M2 6h6v2H2zm0-4h8v2H2z"/></svg>`,
  sidebar: `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 32 32"><path fill="currentColor" d="M28 4H4c-1.1 0-2 .9-2 2v20c0 1.1.9 2 2 2h24c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2M10 26H4V6h6zm18 0H12v-9h10.2l-3.6 3.6L20 22l6-6l-6-6l-1.4 1.4l3.6 3.6H12V6h16z"/></svg>`,
};

function icon(name: string): string {
  return `<span class="inline-flex text-base leading-none shrink-0" aria-hidden="true">${ICONS[name] || ''}</span>`;
}

// "3m ago" style relative time from SQLite UTC timestamps, with the full
// timestamp kept in a title attribute.
export function timeAgo(ts: string | null | undefined): string {
  if (!ts) return '';
  const date = new Date(`${String(ts).replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return escapeHtml(ts);
  const secs = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  let rel;
  if (secs < 60) rel = 'just now';
  else if (secs < 3600) rel = `${Math.floor(secs / 60)}m ago`;
  else if (secs < 86400) rel = `${Math.floor(secs / 3600)}h ago`;
  else if (secs < 30 * 86400) rel = `${Math.floor(secs / 86400)}d ago`;
  else rel = dayText(date.toISOString().slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' });
  return `<span class="whitespace-nowrap" title="${escapeHtml(ts)} UTC">${rel}</span>`;
}

function escapeHtml(str: unknown): string {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c] as string));
}

// Shared shadcn-style class strings. Keep these as the single source of
// truth for each primitive so templates below never hand-roll utilities.

const BUTTON_BASE =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-medium ' +
  'transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ' +
  'disabled:pointer-events-none disabled:opacity-50 h-9 px-4 py-2 w-fit cursor-pointer';

const BUTTON_VARIANTS: Record<string, string> = {
  default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
  destructive: 'bg-destructive text-white shadow-xs hover:bg-destructive/90',
  outline: 'border border-input bg-card shadow-xs hover:bg-accent hover:text-accent-foreground',
  ghost: 'hover:bg-accent hover:text-accent-foreground',
  'ghost-destructive': 'text-destructive hover:bg-destructive/10',
};

function button({ label, variant = 'default', type = 'submit', small = false, name, value, attrs = '' }: {
  label: string; variant?: string; type?: string; small?: boolean; name?: string; value?: string; attrs?: string;
}): string {
  const size = small ? 'h-7 px-2.5 text-xs' : '';
  const extra = (name ? ` name="${name}"` : '') + (value !== undefined ? ` value="${escapeHtml(value)}"` : '') + (attrs ? ` ${attrs}` : '');
  return `<button type="${type}"${extra} class="${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} ${size}">${escapeHtml(label)}</button>`;
}

const INPUT_CLASS =
  'flex h-9 w-full border border-input bg-card px-3 py-1 text-sm shadow-xs ' +
  'transition-colors placeholder:text-muted-foreground focus-visible:outline-none ' +
  'focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

const TEXTAREA_CLASS = INPUT_CLASS.replace('h-9', 'h-auto py-2 font-mono leading-relaxed resize-y overflow-y-auto [field-sizing:content]');

const SELECT_CLASS =
  'flex h-9 w-full items-center border border-input bg-card px-3 py-1 text-sm shadow-xs ' +
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer';

function field({ label, name, type = 'text', required = false, value, placeholder, autofocus = false, minlength, autocomplete, help }: {
  label: string; name: string; type?: string; required?: boolean; value?: string;
  placeholder?: string; autofocus?: boolean; minlength?: number; autocomplete?: string; help?: string;
}): string {
  const attrs = [
    `type="${type}"`,
    `name="${name}"`,
    required ? 'required' : '',
    autofocus ? 'autofocus' : '',
    value !== undefined ? `value="${escapeHtml(value)}"` : '',
    placeholder !== undefined ? `placeholder="${escapeHtml(placeholder)}"` : '',
    minlength !== undefined ? `minlength="${minlength}"` : '',
    autocomplete !== undefined ? `autocomplete="${autocomplete}"` : '',
  ].filter(Boolean).join(' ');

  return `<label class="flex flex-col gap-1.5 text-sm">
    <span class="font-medium text-foreground">${escapeHtml(label)}</span>
    <input ${attrs} class="${INPUT_CLASS}">
    ${help ? `<span class="text-xs text-muted-foreground font-normal">${escapeHtml(help)}</span>` : ''}
  </label>`;
}

const CARD_CLASS =
  'border border-border bg-card text-card-foreground shadow-xs p-6 flex flex-col gap-4';

const FILE_INPUT_CLASS =
  'text-sm file:mr-3 file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm file:font-medium file:cursor-pointer';

// Labeled <select> matching field(); options: [{value, label, selected?}].
function selectField({ label, name, options, required = false, help }: {
  label: string; name: string; required?: boolean; help?: string;
  options: { value: string; label: string; selected?: boolean }[];
}): string {
  const opts = options
    .map((o) => `<option value="${escapeHtml(o.value)}"${o.selected ? ' selected' : ''}>${escapeHtml(o.label)}</option>`)
    .join('');
  return `<label class="flex flex-col gap-1.5 text-sm">
    <span class="font-medium text-foreground">${escapeHtml(label)}</span>
    <select name="${name}"${required ? ' required' : ''} class="${SELECT_CLASS}">${opts}</select>
    ${help ? `<span class="text-xs text-muted-foreground">${escapeHtml(help)}</span>` : ''}
  </label>`;
}

function checkbox({ name, label, checked = false }: { name: string; label: string; checked?: boolean }): string {
  return `<label class="flex items-center gap-2 text-sm">
    <input type="checkbox" name="${name}" value="1"${checked ? ' checked' : ''} class="size-4 accent-primary">
    <span>${escapeHtml(label)}</span>
  </label>`;
}

function preBlock(content: string): string {
  return `<pre class="text-xs bg-muted p-3 overflow-x-auto m-0"><code>${escapeHtml(content)}</code></pre>`;
}

// Write-only secrets table (Name / Updated / Actions), shared by project and
// global settings pages. Standard secrets-manager UI: names and last-updated
// only, edit re-enters the value (never shown), delete removes it outright.
function secretsBlock(settingKeys: any[], base: string, editKey: string): string {
  const editing = editKey && settingKeys.some((s: any) => s.key === editKey);
  return `${settingKeys.length ? secretsTable(settingKeys, base) : ''}
    ${card({
      action: base,
      extraClass: '',
      children: `
      ${editing ? `<p class="text-sm font-medium">Update <code>${escapeHtml(editKey)}</code></p>` : ''}
      <div class="grid gap-4 @4xl:grid-cols-2">
        ${field({ label: 'Name', name: 'key', value: editing ? editKey : '', required: true, placeholder: 'STRIPE_SECRET_KEY' })}
        ${field({ label: 'Value', name: 'value', type: 'password', required: true, autocomplete: 'off' })}
      </div>
      ${button({ label: editing ? 'Update secret' : 'Add secret' })}
    `,
    })}`;
}

function secretsTable(settingKeys: any[], base: string): string {
  const rows = settingKeys
    .map(
      (s: any) => `<tr class="border-b border-border">
        <td class="p-3"><code class="text-sm">${escapeHtml(s.key)}</code></td>
        <td class="p-3 text-sm text-muted-foreground">${timeAgo(s.updated_at)}</td>
        <td class="p-3 text-right whitespace-nowrap">
          <a href="${base}?edit=${encodeURIComponent(s.key)}" class="text-link text-sm no-underline hover:underline mr-3">Edit</a>
          <form method="post" action="${base}/delete" class="inline" data-confirm="delete-secret">
            <input type="hidden" name="key" value="${escapeHtml(s.key)}">
            <button type="submit" class="text-destructive text-sm bg-transparent border-0 p-0 cursor-pointer hover:underline">Delete</button>
          </form>
        </td>
      </tr>`,
    )
    .join('\n');
  return tableCard(`<table class="w-full border-collapse">
    ${tableHead([{ label: 'Name' }, { label: 'Last updated' }, { label: '' }])}
    <tbody>${rows}</tbody>
  </table>`);
}

function card({ action, extraClass = 'max-w-md', dataConfirm, children }: {
  action: string; extraClass?: string; dataConfirm?: string; children: string;
}): string {
  const confirmAttr = dataConfirm ? ` data-confirm="${dataConfirm}"` : '';
  return `<form method="post" action="${action}" class="${CARD_CLASS} ${extraClass}"${confirmAttr}>
    ${children}
  </form>`;
}

const NOTICE_VARIANTS: Record<string, string> = {
  error:
    'border-destructive/50 bg-destructive/10 text-destructive dark:border-destructive dark:bg-destructive/20',
  success:
    'border-emerald-600/30 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-400',
};

function notice({ type, message }: { type: string; message: string }): string {
  const variant = NOTICE_VARIANTS[type] || NOTICE_VARIANTS.error;
  return `<p class="border px-4 py-3 text-sm ${variant}">${escapeHtml(message)}</p>`;
}

// One block of a settings page: what it is on the left, its controls on the
// right. Every settings-like page is a stack of these.
function settingsSection(title: string, text: string, body: string): string {
  return `<section class="border-t border-border pt-6 grid gap-x-10 gap-y-4 @3xl:grid-cols-[15rem_minmax(0,1fr)]">
    <div class="flex flex-col gap-1"><h2 class="text-base font-semibold">${title}</h2>${text ? `<p class="text-sm text-muted-foreground">${text}</p>` : ''}</div>
    <div class="min-w-0 flex flex-col gap-4">${body}</div>
  </section>`;
}

const EMPTY = (text: string) => `<p class="border border-dashed border-input px-4 py-6 text-center text-sm text-muted-foreground">${text}</p>`;

// Read-only address with a copy button.
function copyRow(label: string, value: string): string {
  return `<div class="flex items-center gap-3 px-4 py-2.5"><span class="w-20 shrink-0 text-sm text-muted-foreground">${label}</span><code class="flex-1 min-w-0 text-sm break-all">${escapeHtml(value)}</code><button type="button" data-copy="${escapeHtml(value)}" class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} h-7 px-2.5 text-xs">Copy</button></div>`;
}

// Destructive actions live collapsed behind a <details>, not always on screen.
function dangerDetails({ summary, description, children }: { summary: string; description: string; children: string }): string {
  return `<details class="border-t border-border pt-6">
    <summary class="cursor-pointer text-sm font-medium text-destructive select-none">${escapeHtml(summary)}</summary>
    <div class="mt-3 max-w-md flex flex-col gap-3">
      <p class="text-sm text-muted-foreground">${escapeHtml(description)}</p>
      ${children}
    </div>
  </details>`;
}

// One popover primitive for every disclosure: create forms, upload forms,
// the media browser. summary is a button; panel drops below, right-aligned.
function popover({ summary, variant = 'default', panelClass = 'w-80 p-5', wrapClass = '', children }: {
  summary: string; variant?: string; panelClass?: string; wrapClass?: string; children: string;
}): string {
  return `<details class="relative ${wrapClass}" data-popover>
    <summary class="${BUTTON_BASE} ${BUTTON_VARIANTS[variant]} list-none select-none [&::-webkit-details-marker]:hidden">${summary}</summary>
    <div class="popover-panel absolute right-0 top-full mt-2 z-10 border border-border bg-popover text-popover-foreground shadow-lg ${panelClass}">
      ${children}
    </div>
  </details>`;
}

// A "+" button in the page header that opens a small popover form. All
// create actions use this instead of always-visible forms.
function addPopover({ label, action, children }: { label: string; action: string; children: string }): string {
  return popover({
    summary: `+ ${escapeHtml(label)}`,
    children: `<form method="post" action="${action}" class="flex flex-col gap-4">${children}</form>`,
  });
}

// parent: the page one level up, shown as a link before the title.
function pageHeader(title: string, right = '', parent: { label: string; href: string } | null = null): string {
  const crumb = parent ? `<a class="text-muted-foreground font-normal no-underline hover:text-link" href="${parent.href}">${escapeHtml(parent.label)}</a><span class="mx-2 text-muted-foreground font-normal" aria-hidden="true">/</span>` : '';
  return `<div class="flex items-center justify-between gap-4 flex-wrap">
    <h1 class="text-2xl font-semibold">${crumb}${escapeHtml(title)}</h1>
    <div class="flex items-center gap-2">${right}</div>
  </div>`;
}

// Tables sit on a card surface instead of floating on the page background.
function tableCard(children: string): string {
  return `<div class="border border-border bg-card shadow-xs overflow-x-auto">${children}</div>`;
}

// Header row on a distinct background so tables scan easily.
function tableHead(cols: { label: string; extra?: string }[]): string {
  const ths = cols
    .map((c) => `<th class="p-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground ${c.extra || ''}">${c.label}</th>`)
    .join('\n');
  return `<thead><tr class="border-b border-border bg-muted">${ths}</tr></thead>`;
}

// ---- Layout with sidebar ------------------------------------------------

type LayoutOpts = {
  title: string;
  body: string;
  user?: { email: string } | null;
  projects?: { slug: string; name: string }[];
  project?: { slug: string; name: string; icon?: string } | null;
  notice?: { type: string; message: string } | null;
  bare?: boolean; // auth pages: no sidebar
  hero?: string; // full width band under the home bar
  home?: boolean; // home page: it lists the projects itself, so a top bar instead of the rail
};

// Default mark, or the open project's own icon: an image URL used directly,
// an emoji rendered into the same SVG badge, or nothing (falls back).
function favicon(project: LayoutOpts['project']): string {
  const projectIcon = project?.icon;
  if (projectIcon && /^(https?:)?\//.test(projectIcon)) return escapeHtml(projectIcon);
  const svg = projectIcon
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#111113"/><text x="16" y="22" text-anchor="middle" font-family="system-ui,sans-serif" font-size="17" font-weight="700" fill="#fff">${escapeHtml(projectIcon)}</text></svg>`
    : BRAND_FAVICON;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function layout({ title, body, user = null, projects = [], project = null, notice: pageNotice = null, bare = false, home = false, hero = '' }: LayoutOpts): string {
  const shell = bare
    ? `<main class="mx-auto max-w-md px-6 py-16 flex flex-col gap-6">
        ${pageNotice ? notice(pageNotice) : ''}
        <div class="text-foreground">${BRAND_MARK}</div>
        ${body}
      </main>`
    : `<div class="admin-shell flex min-h-screen${home ? ' admin-shell-home' : ''}">
        ${home ? homeBar(user!) + hero : sidebar({ user: user!, projects, project })}
        <main class="admin-main @container flex-1 min-w-0 px-4 py-4 md:px-8 md:py-8">
          <div class="w-full max-w-6xl flex flex-col gap-5">
            ${pageNotice ? notice(pageNotice) : ''}
            ${body}
          </div>
        </main>
      </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · ${APP_NAME}</title>
  <link rel="icon" href="${favicon(project)}">
  <link rel="stylesheet" href="/public/admin.css?v=${ADMIN_CSS_V}">
  <script>${THEME_SCRIPT}</script>
</head>
<body class="min-h-screen bg-background text-foreground">
  ${shell}
  <script src="/public/admin.js?v=${ADMIN_JS_V}"></script>
</body>
</html>`;
}

const NAV_FOCUS = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';
const NAV_LINK = `flex items-center gap-2.5 px-3 min-h-9 text-sm no-underline text-foreground hover:bg-muted aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground aria-[current=page]:font-medium ${NAV_FOCUS}`;
const PANEL_BUTTON = `inline-flex items-center justify-center size-10 shrink-0 bg-transparent border-0 text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer [&_svg]:size-5 ${NAV_FOCUS}`;
const NAV_BUTTON = `inline-flex items-center justify-center size-10 shrink-0 bg-transparent border-0 text-sidebar-foreground/80 hover:text-sidebar-accent-foreground hover:bg-sidebar-accent cursor-pointer [&_svg]:size-5 ${NAV_FOCUS}`;
const MENU_ROW = 'flex items-center gap-2.5 px-2.5 min-h-10 w-full text-sm text-left no-underline text-foreground bg-transparent border-0 hover:bg-accent hover:text-accent-foreground cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

// Account, instance settings, theme and log out in one menu.
function accountMenu(user: { email: string }, place: string): string {
  return `<details class="relative" data-popover>
    <summary class="${NAV_BUTTON} list-none select-none [&::-webkit-details-marker]:hidden" title="Account and settings" aria-label="Account and settings">${icon('user')}</summary>
    <div class="popover-panel absolute z-50 w-64 border border-border bg-popover text-popover-foreground shadow-lg p-1.5 flex flex-col gap-px ${place}">
      <span class="px-2.5 pt-1.5 pb-2 text-xs text-muted-foreground truncate">${escapeHtml(user.email)}</span>
      <a href="/account" class="${MENU_ROW}">${icon('user')}Account</a>
      <a href="/admin/settings" class="${MENU_ROW}">${icon('settings')}Global settings and secrets</a>
      <button type="button" id="theme-toggle" class="${MENU_ROW}">
        <span class="contents dark:hidden">${icon('moon')}Dark mode</span>
        <span class="hidden dark:contents">${icon('sun')}Light mode</span>
      </button>
      <form method="post" action="/logout" class="border-t border-border mt-1 pt-1"><button type="submit" class="${MENU_ROW}">${icon('logout')}Log out</button></form>
      <span class="px-2.5 py-1 text-xs text-muted-foreground">${APP_NAME} v${APP_VERSION}</span>
    </div>
  </details>`;
}

function homeBar(user: { email: string }): string {
  return `<header class="flex items-center gap-2 h-14 px-4 md:px-8 bg-sidebar text-sidebar-foreground">
    <span class="flex items-center gap-2 font-bold font-mono tracking-tight text-sidebar-primary">${BRAND_MARK}${APP_NAME}</span>
    <span class="ml-auto">${accountMenu(user, 'right-0 top-full mt-1')}</span>
  </header>`;
}

// Project rail plus the open project's panel. Wide screens keep both in place
// and can hide the panel (.nav-collapsed). Phones show a top bar and open both
// as a drawer.
function sidebar({ user, projects, project }: {
  user: { email: string }; projects: { slug: string; name: string; icon?: string }[]; project: any;
}): string {
  const rail = `<div class="w-14 shrink-0 flex flex-col items-center py-2 border-r border-sidebar-border">
    <a href="/admin/projects" title="Home" aria-label="Home" class="grid place-items-center size-10 shrink-0 text-sidebar-foreground ${NAV_FOCUS}">${BRAND_MARK}</a>
    <nav aria-label="Projects" class="flex-1 min-h-0 w-full overflow-y-auto flex flex-col items-center gap-1 mt-2 pt-2 border-t border-sidebar-border">
      ${projects.map((p) => `<a href="/admin/projects/${encodeURIComponent(p.slug)}/collections" data-project="${escapeHtml(p.slug)}" title="${escapeHtml(p.name)}" aria-label="${escapeHtml(p.name)}"${p.slug === project?.slug ? ' aria-current="true"' : ''} class="grid place-items-center size-10 shrink-0 no-underline text-sidebar-foreground border-2 border-transparent hover:bg-sidebar-accent aria-[current=true]:border-sidebar-primary ${NAV_FOCUS}">${projectAvatar(p, 'size-7 text-sm')}</a>`).join('')}
    </nav>
    <div class="pt-2">${accountMenu(user, 'left-0 bottom-full mb-1')}</div>
  </div>`;

  const base = project ? `/admin/projects/${project.slug}` : '';
  const group = (label: string, rows: string) => `<div class="flex flex-col gap-px"><span class="px-3 pb-1.5 text-xs text-muted-foreground">${label}</span>${rows}</div>`;
  const row = (href: string, label: string, i = '', count = '') => `<a data-nav class="${NAV_LINK}" href="${base}${href}">${i ? icon(i) : ''}<span class="flex-1 truncate">${label}</span>${count !== '' ? `<span class="tabular-nums text-xs text-muted-foreground">${count}</span>` : ''}</a>`;
  const collections = (project?.nav ?? []).map((c: any) => row(`/collections/${c.slug}`, escapeHtml(c.name), '', String(c.total))).join('');
  const panel = project
    ? `<div class="nav-panel w-56 flex flex-col bg-card text-card-foreground border-r border-border">
        <div class="flex items-center gap-1 h-14 pl-5 pr-2 shrink-0">
          <span class="flex-1 truncate font-semibold">${escapeHtml(project.name)}</span>
          <button type="button" data-nav-toggle class="${PANEL_BUTTON} max-md:hidden" aria-label="Hide menu" title="Hide menu">${icon('sidebar')}</button>
          <button type="button" data-nav-toggle class="${PANEL_BUTTON} md:hidden" aria-label="Close menu">${icon('x')}</button>
        </div>
        <nav aria-label="Project" class="flex-1 min-h-0 overflow-y-auto px-2 pt-1 pb-4 flex flex-col gap-5">
          ${row('/collections', 'Content', 'document')}
          ${collections ? group('Collections', collections) : ''}
          ${group('Project', row('/media', 'Media', 'gallery') + row('/api-keys', 'API keys', 'key') + row('/transfer', 'Import and export', 'transfer') + row('', 'Settings', 'settings'))}
        </nav>
      </div>`
    : '';

  return `<header class="md:hidden sticky top-0 z-20 flex items-center gap-2 h-14 px-2 bg-sidebar text-sidebar-foreground">
      <button type="button" data-nav-toggle data-nav-open class="${NAV_BUTTON}" aria-label="Open menu" aria-controls="admin-nav" aria-expanded="false">${icon('menu')}</button>
      <span class="flex items-center gap-2 min-w-0 text-sm font-medium text-sidebar-primary">${project ? `${projectAvatar(project, 'size-6 text-xs')}<span class="truncate">${escapeHtml(project.name)}</span>` : `${BRAND_MARK}${APP_NAME}`}</span>
    </header>
    <div data-nav-scrim class="nav-scrim"></div>
    <aside id="admin-nav" aria-label="Main" class="admin-sidebar shrink-0 flex bg-sidebar text-sidebar-foreground">${rail}${panel}</aside>
    ${project ? `<button type="button" data-nav-toggle class="nav-show size-9 items-center justify-center border border-border bg-card text-foreground cursor-pointer ${FOCUS_RING}" aria-label="Show menu" title="Show menu">${icon('sidebar')}</button>` : ''}`;
}

// ---- Auth pages -----------------------------------------------------------

export function setupPage({ error, needsToken = false }: { error?: string; needsToken?: boolean } = {}): string {
  return layout({
    title: `Set up ${APP_NAME}`,
    bare: true,
    body: `
      <h1 class="text-2xl font-semibold">Set up ${APP_NAME}</h1>
      <p class="text-sm text-muted-foreground">No admin account exists yet. Create the one and only admin user.</p>
      ${error ? notice({ type: 'error', message: error }) : ''}
      ${card({
        action: '/setup',
        children: `
        ${needsToken ? `${field({ label: 'Setup token', name: 'setup_token', required: true })}
        <p class="text-sm text-muted-foreground">The server printed this token in its log at startup. It proves you run this server.</p>` : ''}
        ${field({ label: 'Email', name: 'email', type: 'email', required: true, autofocus: !needsToken })}
        ${field({ label: 'Password', name: 'password', type: 'password', required: true, minlength: 8 })}
        ${field({ label: 'Confirm password', name: 'password_confirm', type: 'password', required: true, minlength: 8 })}
        ${button({ label: 'Create admin account' })}
      `,
      })}
    `,
  });
}

export function loginPage({ error, passkeys = false, google = false, password = true }: {
  error?: string; passkeys?: boolean; google?: boolean; password?: boolean;
} = {}): string {
  const alternatives =
    passkeys || google
      ? `<div class="flex flex-col gap-2">
          ${passkeys ? `<button type="button" data-passkey-login class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} h-9 px-4 py-2 w-full">Use a passkey</button>` : ''}
          ${google ? `<a href="/auth/google" class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} h-9 px-4 py-2 w-full no-underline">Continue with Google</a>` : ''}
          <p data-passkey-error class="text-sm text-destructive" hidden></p>
        </div>`
      : '';
  const passwordForm = password
    ? card({
        action: '/login',
        children: `
        ${field({ label: 'Email', name: 'email', type: 'email', required: true, autofocus: true })}
        ${field({ label: 'Password', name: 'password', type: 'password', required: true })}
        ${button({ label: 'Log in' })}
      `,
      })
    : '<p class="text-sm text-muted-foreground">Password login is turned off for this instance. Use a passkey or Google below.</p>';
  return layout({
    title: 'Log in',
    bare: true,
    body: `
      <h1 class="text-2xl font-semibold">Log in</h1>
      ${error ? notice({ type: 'error', message: error }) : ''}
      ${passwordForm}
      ${alternatives}
    `,
  });
}

export function resetPasswordPage({ error }: { error?: string } = {}): string {
  return layout({
    title: 'Set a new password',
    bare: true,
    body: `
      <h1 class="text-2xl font-semibold">Set a new password</h1>
      <p class="text-sm text-muted-foreground">A password reset was requested for this account. Choose a new password to continue.</p>
      ${error ? notice({ type: 'error', message: error }) : ''}
      ${card({
        action: '/reset-password',
        children: `
        ${field({ label: 'New password', name: 'password', type: 'password', required: true, minlength: 8 })}
        ${field({ label: 'Confirm new password', name: 'password_confirm', type: 'password', required: true, minlength: 8 })}
        ${button({ label: 'Set password' })}
      `,
      })}
    `,
  });
}

export function accountPage({ user, projects, credentials = [], google = false, passwordLogin = true, notice: pageNotice }: any): string {
  const canDisable = credentials.length > 0 || google;
  const method = (name: string, state: string, on: boolean, action = '') => `<li class="flex items-center gap-3 px-4 py-2.5 min-h-14 text-sm"><span class="flex-1 min-w-0"><span class="block font-medium">${name}</span><span class="text-muted-foreground">${state}</span></span>${action}<span class="text-xs font-medium px-2 py-0.5 ${on ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground'}">${on ? 'On' : 'Off'}</span></li>`;
  const passwordSwitch = passwordLogin && !canDisable ? '' : `<form method="post" action="/account/login-methods"><input type="hidden" name="password_login" value="${passwordLogin ? 'off' : 'on'}">${button({ label: passwordLogin ? 'Disable password login' : 'Re-enable password login', variant: 'outline', small: true })}</form>`;
  const loginMethods = `<ul class="list-none m-0 p-0 border border-border bg-card shadow-xs divide-y divide-border">
      ${method('Passkeys', credentials.length ? `${credentials.length} registered` : 'None yet', credentials.length > 0)}
      ${method('Google', google ? 'Configured' : 'Add <code>google_client_id</code> and <code>google_client_secret</code> in Global settings', google)}
      ${method('Email and password', !passwordLogin ? 'The login page offers passkeys and Google only' : canDisable ? 'Locked out later? Set <code>FORCE_PASSWORD_RESET=1</code> in .env and restart' : 'Add a passkey or Google before you turn this off', passwordLogin, passwordSwitch)}
    </ul>`;
  const passkeyRows = credentials
    .map(
      (c: any) => `<tr class="border-b border-border">
        <td class="p-2 text-sm">${escapeHtml(c.name)}</td>
        <td class="p-2 text-sm text-muted-foreground">${timeAgo(c.created_at)}</td>
        <td class="p-2 text-right">
          <form method="post" action="/account/passkeys/${c.id}/delete">
            ${button({ label: 'Remove', variant: 'ghost', small: true })}
          </form>
        </td>
      </tr>`,
    )
    .join('\n');

  return layout({
    title: 'Account',
    user,
    projects,
    notice: pageNotice,
    body: `
      ${pageHeader('Account')}
      ${settingsSection('Passkeys', 'Sign in with your device instead of the password.', `
        ${passkeyRows ? tableCard(`<table class="w-full border-collapse">
          ${tableHead([{ label: 'Name' }, { label: 'Added' }, { label: '' }])}
          <tbody>${passkeyRows}</tbody>
        </table>`) : ''}
        <div class="flex flex-wrap items-center gap-3">
          <input type="text" data-passkey-name aria-label="Passkey name" placeholder="Name, for example MacBook" class="${INPUT_CLASS} flex-1 min-w-48 max-w-sm" />
          <button type="button" data-passkey-register class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline}">Add a passkey</button>
          <p data-passkey-error class="text-sm text-destructive" hidden></p>
        </div>`)}
      ${settingsSection('Login methods', 'How you can sign in.', loginMethods)}
      ${settingsSection('Password', 'At least 8 characters.', card({
        action: '/account/password',
        extraClass: '',
        children: `
        ${field({ label: 'Current password', name: 'current_password', type: 'password', required: true })}
        <div class="grid gap-4 @4xl:grid-cols-2">
          ${field({ label: 'New password', name: 'password', type: 'password', required: true, minlength: 8 })}
          ${field({ label: 'Confirm new password', name: 'password_confirm', type: 'password', required: true, minlength: 8 })}
        </div>
        ${button({ label: 'Change password' })}`,
      }))}
    `,
  });
}

// ---- Projects -------------------------------------------------------------

// Identifiable per-project mark: uploaded logo URL > emoji > auto initials
// avatar with a hue derived from the slug (stable, no config needed).
export function projectAvatar(p: any, size = 'size-7 text-sm'): string {
  const icon = (p.icon || '').trim();
  if (/^(https?:)?\//.test(icon)) {
    return `<img src="${escapeHtml(icon)}" alt="" class="${size} object-contain shrink-0 bg-white">`;
  }
  if (icon) {
    return `<span class="${size} flex items-center justify-center shrink-0 text-base">${escapeHtml(icon)}</span>`;
  }
  let hash = 0;
  for (const c of p.slug) hash = (hash * 31 + c.charCodeAt(0)) % 360;
  const letter = [...p.name.replace(/^the\s+/i, '').trim()][0]?.toUpperCase() ?? '?';
  // Four squares like the brand mark, in tones of one color picked by the slug.
  const tone = (l: number, turn = 0) => `oklch(${l} 0.17 ${hash + turn})`;
  return `<span class="${size} flex items-center justify-center shrink-0 font-bold text-white" style="background: conic-gradient(${tone(0.5)} 25%, ${tone(0.42, 20)} 0 50%, ${tone(0.5)} 0 75%, ${tone(0.56, -15)} 0)">${escapeHtml(letter)}</span>`;
}

const count = (n: number) => Math.round(n).toLocaleString('en-US');
const millis = (v: number | null) => (v === null ? '-' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);
const average = (t: any) => (t?.n ? t.ms / t.n : null);

// Hover label of one chart point, kept inside the chart at both ends.
const tip = (text: string, i: number, n: number) => `<span class="absolute z-10 bottom-full mb-1 ${i < n / 4 ? 'left-0' : i > (n * 3) / 4 ? 'right-0' : 'left-1/2 -translate-x-1/2'} hidden group-hover:block pointer-events-none whitespace-nowrap bg-foreground text-background text-xs px-2 py-1">${text}</span>`;

// Trend line from zero, with a dot on the last value. Hover shows each point.
function sparkline(rows: { n: number; tip: string }[], { height = 'h-12', name = '' } = {}): string {
  const top = Math.max(1e-9, ...rows.map((r) => r.n)) * 1.08;
  const last = rows.length - 1;
  const y = (n: number) => (100 - (n / top) * 100).toFixed(1);
  const line = rows.map((r, i) => `${i ? 'L' : 'M'}${i} ${y(r.n)}`).join('');
  return `<div class="relative ${height} flex text-primary" role="img" aria-label="${escapeHtml(name)}: ${rows.map((r) => Math.round(r.n * 10) / 10).join(', ')}">
    <svg class="absolute inset-0 size-full overflow-visible" viewBox="0 0 ${Math.max(1, last)} 100" preserveAspectRatio="none" aria-hidden="true"><path d="${line}L${last} 100L0 100Z" fill="currentColor" opacity="0.14"/><path d="${line}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
    ${rows.map((r, i) => `<span class="group relative flex-1 min-w-0"><span class="absolute size-2 -translate-x-1/2 translate-y-1/2 rounded-full bg-primary${i === last ? '' : ' hidden group-hover:block'}" style="left:${((i / Math.max(1, last)) * 100).toFixed(1)}%;bottom:${((r.n / top) * 100).toFixed(1)}%"></span>${tip(r.tip, i, rows.length)}</span>`).join('')}
  </div>`;
}

// Change against an earlier period: arrow, percent, and color for good or bad.
// Under 1% counts as no change.
function delta(now: number, before: number, against: string, lessIsBetter = false): string {
  if (!before) return '';
  const pct = Math.round(((now - before) / before) * 100);
  if (!pct) return `<span class="text-xs text-muted-foreground whitespace-nowrap">Same as ${against}</span>`;
  const good = pct > 0 !== lessIsBetter;
  return `<span class="inline-flex items-center gap-1 text-xs whitespace-nowrap"><span class="inline-flex items-center gap-0.5 font-medium tabular-nums ${good ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive'}">${pct > 0 ? ICONS.up : ICONS.down}<span class="sr-only">${pct > 0 ? 'Up' : 'Down'} </span>${count(Math.abs(pct))}%</span><span class="text-muted-foreground">vs ${against}</span></span>`;
}

// Bar chart from plain elements: bars = [{ n, tip, label?, mark? }], mark is a
// second value drawn as a line. Tooltips are CSS only.
function bars(rows: { n: number; tip: string; label?: string; mark?: number; weak?: boolean }[], { height = 'h-32', fill = 'bg-primary', axis = true, name = '' } = {}): string {
  const max = Math.max(1, ...rows.map((r) => Math.max(r.n, r.mark ?? 0)));
  const unit = 10 ** Math.floor(Math.log10(max));
  const top = axis ? [1, 1.5, 2, 3, 4, 6, 8, 10].map((m) => m * unit).find((m) => m >= max)! : max;
  const y = (n: number) => (100 - (n / top) * 100).toFixed(1);
  return `<div>
    <div class="relative ${height} border-b border-border flex gap-0.5${axis ? ' mt-5' : ''}" role="img" aria-label="${escapeHtml(name)}: ${rows.map((r) => r.n).join(', ')}">
      ${axis ? [1, 0.5].filter((f) => Number.isInteger(top * f)).map((f) => `<span class="absolute inset-x-0 border-t border-border text-xs text-muted-foreground" style="bottom:${f * 100}%">${f === 1 || rows.slice(0, 4).every((x) => x.n < top * 0.45) ? `<span class="absolute bottom-0.5 left-0 tabular-nums">${count(top * f)}</span>` : ''}</span>`).join('') : ''}
      ${rows.map((r, i) => `<span class="group relative flex-1 min-w-0 flex items-end hover:bg-foreground/5"><span class="w-full ${fill}${r.weak ? ' opacity-50' : ''}" style="height:${(r.n / top) * 100}%"></span>${tip(r.tip, i, rows.length)}</span>`).join('')}
      ${rows.some((r) => r.mark) ? `<svg class="absolute inset-0 size-full overflow-visible pointer-events-none text-foreground/70" viewBox="0 0 ${rows.length} 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 ${y(rows[0].mark ?? 0)}${rows.map((r, i) => `V${y(r.mark ?? 0)}H${i + 1}`).join('')}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>` : ''}
    </div>
    ${rows.some((r) => r.label) ? `<div class="flex gap-0.5 mt-1 text-xs text-muted-foreground tabular-nums" aria-hidden="true">${rows.map((r) => `<span class="flex-1 min-w-0 whitespace-nowrap">${r.label ?? ''}</span>`).join('')}</div>` : ''}
  </div>`;
}

// Home: how the API is doing, then every project with its traffic and what
// goes live next. admin.js refreshes [data-live] parts while the page is open.
export function projectListPage({ user, projects, overview, tz = 'UTC', notice: pageNotice }: any): string {
  const { requests: r, server } = overview;
  const key = dayKeyer(tz);
  const today = key(new Date());
  const perMinute = r.lastHour.slice(-6, -1).reduce((a: number, b: number) => a + b, 0) / 5;
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
  const failed = r.today.errors;
  const week = r.days.slice(-8, -1).reduce(addTotals, emptyTotals());
  const dayName = (d: string) => dayText(d, { day: 'numeric', month: 'short' });
  const trend = (value: (d: any) => number, text: (n: number) => string, name: string) => sparkline(r.days.slice(-15, -1).map((d: any) => ({ n: value(d), tip: `${dayName(d.day)}: ${text(value(d))}` })), { height: 'h-8', name: `${name}, last 14 days` });
  const figure = (label: string, value: string, note: string, chart = '') => `<div class="min-w-0 flex items-end gap-4"><div class="shrink-0"><dt class="text-xs text-muted-foreground">${label}</dt><dd class="m-0 text-xl font-semibold tracking-tight">${value}</dd><dd class="m-0 h-4 text-xs text-muted-foreground">${note}</dd></div>${chart ? `<dd class="m-0 flex-1 min-w-0 max-w-32 pb-1 @max-lg:hidden">${chart}</dd>` : ''}</div>`;
  const p95 = (d: any) => percentile(d, 0.95);

  const hero = `<section data-live="hero" aria-label="API traffic" class="bg-sidebar"><div class="@container dark text-foreground w-full max-w-[76rem] mx-auto px-4 md:px-8 pt-1 pb-5 flex flex-col gap-4">
    <div class="grid gap-x-10 gap-y-4 @3xl:grid-cols-[15rem_minmax(0,1fr)] items-end">
      <div class="flex flex-col gap-2 @3xl:pb-5">
        <h1><span class="block text-5xl font-semibold tracking-tighter leading-none">${count(r.today.n)}</span><span class="block mt-1.5 text-base font-normal">requests today</span></h1>
        ${r.change === null ? '' : delta(1 + r.change, 1, 'yesterday by now')}
        <p class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          ${failed ? `<span${failed >= r.today.n / 100 ? ' class="text-destructive font-medium"' : ''}>${count(failed)} failed</span>` : r.today.n ? '<span>No failures</span>' : ''}
          <span>${perMinute.toFixed(perMinute && perMinute < 10 ? 1 : 0)} a minute now</span>
        </p>
      </div>
      <div class="min-w-0">
        <div class="flex gap-4 text-xs text-muted-foreground justify-end -mb-4"><span class="flex items-center gap-1.5"><span class="size-2.5 bg-primary"></span>Today</span><span class="flex items-center gap-1.5"><span class="w-3 h-0.5 bg-foreground/70"></span>Yesterday</span></div>
        ${bars(r.hours.map((t: any, h: number) => ({ n: t.n, mark: r.yesterdayHours[h].n, weak: h === r.nowHour, label: h % 6 ? '' : hh(h), tip: `${hh(h)}: ${h > r.nowHour ? '' : `${count(t.n)}${h === r.nowHour ? ' so far' : ''}, ${millis(average(t))} average. `}Yesterday ${count(r.yesterdayHours[h].n)}` })), { height: 'h-28', name: 'Requests by hour today' })}
      </div>
    </div>
    <dl class="m-0 pt-4 border-t border-border grid grid-cols-2 @3xl:grid-cols-4 gap-x-8 gap-y-4">
      ${figure('Average response', millis(average(r.today)), delta(average(r.today), average(week), '7 days', true), trend(average, millis, 'Average response'))}
      ${figure('p95 response', millis(p95(r.today)), delta(p95(r.today), p95(week), '7 days', true), trend(p95, millis, 'p95 response'))}
      ${figure('This month', count(r.month.n), 'requests', trend((d) => d.n, (n) => `${count(n)} requests`, 'Requests a day'))}
      ${figure('In total', count(r.allTime.n), r.allTime.from ? `since ${dayName(key(new Date(r.allTime.from)))}` : 'requests')}
    </dl>
  </div></section>`;

  const card = (p: any) => {
    const base = `/admin/projects/${encodeURIComponent(p.slug)}/collections`;
    const days: number[] = p.requests?.days ?? new Array(15).fill(0);
    const soon = p.times.filter((ts: string) => key(ts) < addDays(today, 14)).length;
    const states = [['published', p.published], ['scheduled', p.scheduled], ['draft', p.drafts]].filter(([, n]) => n);
    return `<section class="min-w-0 border border-border bg-card shadow-xs p-5 flex flex-col gap-4">
      <div class="flex items-center gap-3">
        ${projectAvatar(p, 'size-9 text-lg')}
        <h3 class="flex-1 min-w-0 truncate text-base font-semibold"><a class="text-foreground no-underline hover:text-link" href="${base}">${escapeHtml(p.name)}</a></h3>
        <span data-live="p-${escapeHtml(p.slug)}" class="flex flex-col items-end text-sm text-muted-foreground"><span><b class="text-foreground tabular-nums">${count(p.requests?.today.n ?? 0)}</b> today</span>${p.requests ? delta(p.requests.soFar, p.requests.before, 'yesterday') : ''}</span>
      </div>
      <div class="flex flex-col gap-1">${sparkline(days.slice(0, -1).map((n, i) => ({ n, tip: `${dayText(addDays(today, i - 14), { day: 'numeric', month: 'short' })}: ${count(n)} requests` })), { name: 'Requests a day, last 14 full days' })}
        <span class="flex justify-between text-xs text-muted-foreground border-t border-border pt-1"><span>${dayText(addDays(today, -14), { day: 'numeric', month: 'short' })}</span><span>Yesterday</span></span></div>
      <p class="flex flex-wrap gap-x-4 gap-y-1 text-sm">${states.map(([s, n]) => `<span class="flex items-center gap-1.5 whitespace-nowrap"><span class="size-2.5 ${STATE_FILL[s]}"></span>${count(n)} ${s === 'draft' && n !== 1 ? 'drafts' : s}</span>`).join('') || '<span class="text-muted-foreground">No entries yet</span>'}</p>
      <div class="border-t border-border pt-3 text-sm">${p.upcoming.length
        ? `<p class="text-muted-foreground mb-1">${soon ? `${soon} going live in the next 14 days` : 'Next to go live'}</p>
          <ul class="list-none m-0 p-0">${p.upcoming.slice(0, 3).map((e: any) => `<li class="flex gap-3 py-1"><span class="w-12 shrink-0 text-muted-foreground tabular-nums">${dayText(key(e.published_at), { day: 'numeric', month: 'short' })}</span><a class="min-w-0 truncate text-foreground no-underline hover:text-link" href="${base}/${e.collection.slug}/${e.slug}">${escapeHtml(e.label)}</a></li>`).join('')}</ul>`
        : '<p class="text-muted-foreground">Nothing scheduled</p>'}</div>
    </section>`;
  };

  const uptime = server.uptime >= 172800 ? `${Math.floor(server.uptime / 86400)} days` : server.uptime >= 7200 ? `${Math.floor(server.uptime / 3600)} hours` : `${Math.floor(server.uptime / 60)} min`;
  const facts: [string, string][] = [
    ['Running for', uptime],
    ['Memory', `${Math.round(server.memory / 1048576)} MB`],
    ['Slow queries, 24 hours', server.slow.n ? `<a class="text-link" href="/admin/settings">${count(server.slow.n)}</a>` : '0'],
    ['Unchanged replies (304)', r.today.n ? `${Math.round((r.today.notModified / r.today.n) * 100)}%` : '-'],
    ['MCP calls today', count(r.mcpToday)],
  ];
  const panel = (title: string, note: string, body: string) => `<section class="min-w-0 border border-border bg-card shadow-xs p-5 flex flex-col gap-3"><div class="flex items-baseline justify-between gap-3"><h2 class="text-base font-semibold">${title}</h2><span class="text-sm text-muted-foreground">${note}</span></div>${body}</section>`;

  return layout({
    title: 'Home',
    home: true,
    hero,
    user,
    projects,
    notice: pageNotice,
    body: `
      <div class="flex items-center justify-between gap-4"><h2 class="text-xl font-semibold">Projects</h2>${addPopover({
        label: 'New project',
        action: '/admin/projects',
        children: `
        ${field({ label: 'Name', name: 'name', required: true, placeholder: 'My Blog' })}
        <p class="text-xs text-muted-foreground">The URL slug is generated automatically.</p>
        ${button({ label: 'Create project' })}
      `,
      })}</div>
      ${overview.projects.length ? `<div class="grid gap-4 @2xl:grid-cols-2 @4xl:grid-cols-3">${overview.projects.map(card).join('')}</div>` : '<p class="border border-border bg-card p-5 text-muted-foreground">No projects yet. Create one to get an API.</p>'}
      <div data-live="server" class="grid gap-4 @4xl:grid-cols-3">
        ${panel('Last hour', `${count(r.lastHour.reduce((a: number, b: number) => a + b, 0))} requests`, bars(r.lastHour.map((n: number, i: number) => ({ n, weak: i === 59, tip: `${i === 59 ? 'This minute' : `${59 - i} min ago`}: ${count(n)}` })), { height: 'h-32', axis: false, name: 'Requests a minute, last hour' }))}
        ${panel('Last 30 days', `${count(r.days.reduce((a: number, d: any) => a + d.n, 0))} requests`, delta(week.n, r.days.slice(-15, -8).reduce((a: number, d: any) => a + d.n, 0), 'the 7 days before') + bars(r.days.map((d: any, i: number) => ({ n: d.n, tip: `${dayText(d.day, { day: 'numeric', month: 'short' })}: ${count(d.n)}, ${millis(average(d))} average`, weak: i === 29, label: i % 10 ? '' : dayText(d.day, { day: 'numeric', month: 'short' }) })), { height: 'h-24', name: 'Requests a day, last 30 days' }))}
        ${panel('Server', `v${APP_VERSION}`, `<dl class="m-0 text-sm divide-y divide-border">${facts.map(([k, x]) => `<div class="flex justify-between gap-3 py-1.5"><dt class="text-muted-foreground">${k}</dt><dd class="m-0 font-medium tabular-nums">${x}</dd></div>`).join('')}</dl>`)}
      </div>
    `,
  });
}

export function projectDetailPage({ user, projects, project, settingKeys, globalSettingKeys = [], editKey = '', storages = [], mediaStorage = '', mediaFileCount = 0, webhookUrl = '', hasWebhookSecret = false, logoSource = '', notice: pageNotice }: any): string {
  const settingsBase = `/admin/projects/${encodeURIComponent(project.slug)}/settings`;
  return layout({
    title: project.name,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Settings')}
      ${settingsSection('Name and logo', `Used in this admin. The project slug <code>${escapeHtml(project.slug)}</code> stays the same.`, card({
        action: `/admin/projects/${encodeURIComponent(project.slug)}/rename`,
        extraClass: '',
        children: `
        <div class="flex items-start gap-5">${projectAvatar(project, 'size-16 text-3xl')}
          <div class="flex-1 min-w-0 grid gap-4 @4xl:grid-cols-2">
            ${field({ label: 'Name', name: 'name', value: project.name, required: true })}
            ${field({ label: 'Logo', name: 'logo', value: logoSource || (project.icon?.startsWith('/admin/') ? '' : project.icon) || '', placeholder: 'https://example.com', help: 'Your site address or an image URL' })}
          </div></div>
        ${button({ label: 'Save' })}`,
      }))}
      ${settingsSection('Media storage', 'Where new uploads go.', card({
        action: `/admin/projects/${encodeURIComponent(project.slug)}/storage`,
        extraClass: '',
        children: `
        ${selectField({
          label: 'Storage',
          name: 'storage',
          options: [
            { value: 'local', label: 'Local disk (default)', selected: !mediaStorage || mediaStorage === 'local' },
            ...storages.map((s: string) => ({ value: s, label: `${s} (shared S3)`, selected: mediaStorage === s })),
          ],
        })}
        ${storages.length ? '' : '<p class="text-sm text-muted-foreground">To use R2 or S3, add a storage in <a class="text-link" href="/admin/settings">Global settings</a>.</p>'}
        ${button({ label: 'Use this storage' })}`,
      }))}
      ${settingsSection('Publish webhook', 'Called when content goes live, changes or is removed, so your site can rebuild.', card({
        action: `/admin/projects/${encodeURIComponent(project.slug)}/webhook`,
        extraClass: '',
        children: `
        ${field({ label: 'Webhook URL', name: 'webhook_url', value: webhookUrl, placeholder: 'https://api.example.com/rebuild-hook' })}
        ${field({
          label: 'Webhook secret',
          name: 'webhook_secret',
          type: 'password',
          autocomplete: 'off',
          help: (hasWebhookSecret ? 'Saved. Leave blank to keep it. ' : 'Optional. ') + 'Signs each request in X-Boring-Signature (HMAC-SHA256).',
        })}
        ${button({ label: 'Save webhook' })}`,
      }))}
      ${settingsSection('Project secrets', 'Stored encrypted. A value is never shown again.', `${secretsBlock(settingKeys, settingsBase, editKey)}
        ${globalSettingKeys.length ? `<p class="text-sm text-muted-foreground">Also available from Global settings: ${globalSettingKeys.map((s: any) => `<code>${escapeHtml(s.key)}</code>`).join(', ')}</p>` : ''}`)}

      ${dangerDetails({
        summary: 'Delete project',
        description: 'This permanently deletes the project database file. Local media files are kept unless you tick the box. This cannot be undone.',
        children: card({
          action: `/admin/projects/${encodeURIComponent(project.slug)}/delete`,
          extraClass: 'border-destructive/50',
          dataConfirm: 'delete-project',
          children: `
          ${field({ label: 'Type the project slug to confirm', name: 'confirm', required: true, placeholder: project.slug })}
          ${mediaFileCount > 0
            ? checkbox({ name: 'delete_media', label: `Also delete this project's ${mediaFileCount} local media file(s) (files still used by other projects are kept)` })
            : '<p class="text-xs text-muted-foreground m-0">No local media files.</p>'}
          ${button({ label: 'Delete project', variant: 'destructive' })}
        `,
        }),
      })}
    `,
  });
}

export function globalSettingsPage({ user, projects, settingKeys, editKey = '', storages = [], storageEdit = null, slowQueries = [], notice: pageNotice }: any): string {
  // storages: [{name, endpoint, bucket, key, region, public_url}] with the
  // secret never included. storageEdit pre-fills the form for one of them.
  const s = storageEdit || {};
  const editingStorage = !!storageEdit;
  const storageRows = storages
    .map(
      (st: any) => `<tr class="border-b border-border">
        <td class="p-3 whitespace-nowrap"><code class="text-sm">${escapeHtml(st.name)}</code></td>
        <td class="p-3 text-sm text-muted-foreground break-words max-md:max-w-36"><span class="text-foreground">${escapeHtml(st.bucket)}</span><br>${escapeHtml(st.endpoint.replace(/^https?:\/\//, ''))}</td>
        <td class="p-3 text-sm text-muted-foreground max-md:hidden">${escapeHtml(st.public_url || '')}</td>
        <td class="p-3 text-right whitespace-nowrap">
          <a href="/admin/settings?storage=${encodeURIComponent(st.name)}" class="text-link text-sm no-underline hover:underline mr-3">Edit</a>
          <form method="post" action="/admin/settings/storage/delete" class="inline" data-confirm="delete-secret">
            <input type="hidden" name="name" value="${escapeHtml(st.name)}">
            <button type="submit" class="text-destructive text-sm bg-transparent border-0 p-0 cursor-pointer hover:underline">Delete</button>
          </form>
        </td>
      </tr>`,
    )
    .join('\n');
  const storagesTable = tableCard(`<table class="w-full border-collapse">
    ${tableHead([{ label: 'Name' }, { label: 'Bucket' }, { label: 'Public URL', extra: 'max-md:hidden' }, { label: '' }])}
    <tbody>${storageRows}</tbody>
  </table>`);
  return layout({
    title: 'Settings',
    user,
    projects,
    notice: pageNotice,
    body: `
      ${pageHeader('Global settings')}
      ${settingsSection('Secrets', 'For every project. Stored encrypted, a value is never shown again.', secretsBlock(settingKeys, '/admin/settings', editKey))}
      ${settingsSection('Shared S3 storages', 'R2, MinIO or S3 buckets that any project can use for media.', `
        ${storageRows ? storagesTable : ''}
        <details class="border border-border bg-card shadow-xs"${editingStorage || !storageRows ? ' open' : ''}>
        <summary class="px-6 py-4 text-sm font-medium cursor-pointer ${FOCUS_RING}">${editingStorage ? `Edit <code>${escapeHtml(s.name)}</code>` : 'Add a storage'}</summary>
        <form method="post" action="/admin/settings/storage" class="px-6 pb-6 grid gap-4 @4xl:grid-cols-2 items-start">
          ${editingStorage
            ? `<input type="hidden" name="name" value="${escapeHtml(s.name)}">`
            : field({ label: 'Name', name: 'name', required: true, placeholder: 'r2-main' })}
          ${field({ label: 'Bucket', name: 'bucket', required: true, value: s.bucket || '' })}
          ${field({ label: 'Endpoint', name: 'endpoint', required: true, value: s.endpoint || '', placeholder: 'https://<account>.r2.cloudflarestorage.com' })}
          ${field({ label: 'Region', name: 'region', value: s.region || '', placeholder: 'auto' })}
          ${field({ label: 'Access key', name: 'key', required: true, value: s.key || '', autocomplete: 'off', help: 'Use a key limited to this bucket: read, write, delete and list objects.' })}
          ${field({ label: 'Secret key', name: 'secret', type: 'password', required: !editingStorage, autocomplete: 'off', help: editingStorage ? 'Saved. Leave blank to keep it.' : undefined })}
          <div class="@4xl:col-span-2 flex flex-col gap-4">
            ${field({ label: 'Public URL', name: 'public_url', value: s.public_url || '', placeholder: 'https://cdn.example.com', help: 'Your own domain for the bucket, used in content links' })}
            ${checkbox({ name: 'skip_test', label: 'Save without testing' })}
            <div class="flex items-center gap-4">${button({ label: editingStorage ? 'Test and update storage' : 'Test and save storage' })}
            ${editingStorage ? '<a href="/admin/settings" class="text-sm text-muted-foreground no-underline hover:underline">Cancel edit</a>' : ''}</div>
          </div>
        </form></details>`)}

      ${slowQueries.length ? `<div class="border-t border-border pt-6 flex flex-col gap-1"><h2 class="text-base font-semibold">Slow queries</h2>
      <p class="text-sm text-muted-foreground">Over 10 ms, last 30 days.</p></div>
      ${tableCard(`<table class="w-full border-collapse">
        ${tableHead([{ label: 'Database', extra: 'max-md:hidden' }, { label: 'Query' }, { label: 'Count' }, { label: 'Average', extra: 'max-md:hidden' }, { label: 'Slowest' }, { label: 'Last', extra: 'max-md:hidden' }])}
        <tbody>${slowQueries.map((q: any) => `<tr class="border-b border-border">
          <td class="p-3 text-sm whitespace-nowrap max-md:hidden">${escapeHtml(q.db.replace(/^project:/, ''))}</td>
          <td class="p-3 text-sm text-muted-foreground md:min-w-80"><code class="break-words">${escapeHtml(q.sql.replace(/\s+/g, ' ').slice(0, 200))}</code></td>
          <td class="p-3 text-sm">${q.n}</td>
          <td class="p-3 text-sm whitespace-nowrap max-md:hidden">${Math.round(q.avg_ms)} ms</td>
          <td class="p-3 text-sm whitespace-nowrap">${Math.round(q.max_ms)} ms</td>
          <td class="p-3 text-sm text-muted-foreground whitespace-nowrap max-md:hidden">${dayText(q.last_at.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })}</td>
        </tr>`).join('')}</tbody>
      </table>`)}` : ''}
    `,
  });
}

// ---- Publishing calendar --------------------------------------------------

// UTC timestamp -> YYYY-MM-DD in the reader's timezone. An unknown zone (the
// value is a client cookie) falls back to UTC.
export function dayKeyer(tz: string): (ts: string | Date) => string {
  let f: Intl.DateTimeFormat;
  try { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz }); } catch { f = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }); }
  return (ts) => f.format(typeof ts === 'string' ? new Date(`${ts.replace(' ', 'T')}Z`) : ts);
}

// Day of a stored date in the reader's timezone. A date without a time is
// already a day.
export function dayOf(ts: string, key: (ts: string | Date) => string): string {
  if (/^\d{4}-\d\d-\d\d$/.test(ts)) return ts;
  const d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(ts) ? `${ts.replace(' ', 'T')}Z` : ts);
  return Number.isNaN(d.getTime()) ? '' : key(d);
}

// HH:MM of a UTC timestamp in the reader's timezone.
function timeOfDay(ts: string, tz: string): string {
  const d = new Date(`${ts.replace(' ', 'T')}Z`);
  const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  try { return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: tz }).format(d); } catch { return ts.slice(11, 16); }
}

const addDays = (key: string, n: number) => new Date(Date.parse(key) + n * 864e5).toISOString().slice(0, 10);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
// Formatters are costly to build and a page formats 100+ dates, so keep them.
const dayFormats = new Map<string, Intl.DateTimeFormat>();
function dayText(key: string, opts: Intl.DateTimeFormatOptions): string {
  const id = JSON.stringify(opts);
  let f = dayFormats.get(id);
  if (!f) dayFormats.set(id, (f = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts })));
  return f.format(new Date(key));
}
const inDays = (n: number) => (n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Clock time only; admin.js rewrites it to the reader's timezone.
const clock = (ts: string) => `<time data-utc="${isoUtc(ts)}" data-format="time" class="tabular-nums whitespace-nowrap">${escapeHtml(ts.slice(11, 16))}</time>`;

const FOCUS_RING = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
const STATE_FILL: Record<string, string> = {
  published: 'bg-primary',
  scheduled: 'bg-primary/40',
  draft: 'bg-muted-foreground/40',
};
// One month, full width. A day shows what went or goes live. Days ahead without
// anything offer to schedule a draft. Phones show one mark per entry.
function calendar({ base, month, entries, tz }: any): string {
  const key = dayKeyer(tz);
  const today = key(new Date());
  const first = `${month}-01`;
  const following = `${addDays(first, 32).slice(0, 7)}-01`;
  const perDay = new Map<string, any[]>();
  for (const e of entries) {
    const k = dayOf(e.day, key);
    if (!k.startsWith(month)) continue;
    const list = perDay.get(k);
    if (list) list.push(e); else perDay.set(k, [e]);
  }
  const mark = (e: any) => `<span class="size-2 shrink-0 ${STATE_FILL[entryState(e.status, e.published_at)]}" aria-hidden="true"></span>`;
  const cells = Array.from({ length: dayDiff(following, first) }, (_, i) => {
    const k = addDays(first, i);
    const list = perDay.get(k) ?? [];
    const num = `<span class="grid place-items-center size-6 text-xs tabular-nums ${k === today ? 'bg-foreground text-background font-semibold' : k < today ? 'text-muted-foreground' : 'text-foreground'}">${i + 1}</span>`;
    const label = `${dayText(k, { day: 'numeric', month: 'long' })}: ${list.length ? plural(list.length, 'entry').replace('entrys', 'entries') : 'nothing'}`;
    const open = list.length || k >= today;
    return `<div class="group relative min-w-0 min-h-14 @2xl:min-h-28 p-1 @2xl:p-1.5 border-b border-r border-border flex flex-col gap-1 ${k < today ? 'bg-muted/40' : 'bg-card'}"${i ? '' : ` style="grid-column-start: ${((new Date(first).getUTCDay() + 6) % 7) + 1}"`}>
      ${open ? `<a href="${base}?day=${k}" aria-label="${label}" class="w-fit no-underline after:absolute after:inset-0 ${FOCUS_RING}">${num}</a>` : num}
      ${list.length ? `<span class="flex flex-wrap gap-1 px-1 @2xl:hidden">${list.slice(0, 6).map(mark).join('')}</span>` : ''}
      ${list.slice(0, 3).map((e) => `<a href="${base}/${e.slug}" title="${escapeHtml(e.label || e.slug)}" class="relative z-1 hidden @2xl:flex items-baseline gap-1.5 px-1 text-xs leading-5 no-underline text-foreground hover:text-link">${mark(e)}<span class="line-clamp-2">${escapeHtml(e.label || e.slug)}</span></a>`).join('')}
      ${list.length > 3 ? `<span class="hidden @2xl:block px-1 text-xs text-muted-foreground">${list.length - 3} more</span>` : ''}
      ${!list.length && k >= today ? '<span class="hidden @2xl:block mt-auto px-1 text-xs text-link opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" aria-hidden="true">Schedule a draft</span>' : ''}
    </div>`;
  }).join('');
  return `<section aria-label="Calendar" class="flex flex-col gap-3">
    <div class="border-t border-l border-border">
      <div class="grid grid-cols-7 border-b border-r border-border">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<span class="px-2 py-1.5 text-xs text-muted-foreground">${d}</span>`).join('')}</div>
      <div class="grid grid-cols-7">${cells}</div>
    </div>
    <p class="text-xs text-muted-foreground flex gap-4">${STATES.slice(0, 2).map(([s, label]) => `<span class="flex items-center gap-1.5"><span class="size-2 ${STATE_FILL[s]}"></span>${label}</span>`).join('')}</p>
  </section>`;
}

// When entries were published: weekday by hour, and by month, for all entries
// or one author, category or other repeating value.
function patternView({ base, patterns, tz }: any): string {
  const cut = patterns.by.indexOf(':');
  const filter = patterns.filters.find((f: any) => f.name === patterns.by.slice(0, cut));
  const value = patterns.by.slice(cut + 1);
  const rows = filter ? patterns.rows.filter((r: any) => String(r[filter.column]) === value) : patterns.rows;
  let f: Intl.DateTimeFormat;
  const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' };
  try { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: tz }); } catch { f = new Intl.DateTimeFormat('en-CA', opts); }
  // Offsets only change at a whole hour or so, format each distinct hour once.
  const seen = new Map<number, string>();
  const local = (t: number) => { const h = Math.floor(t / 9e5); let s = seen.get(h); if (!s) seen.set(h, (s = f.format(h * 9e5))); return s; };
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const weekdays = new Array(7).fill(0);
  const months = new Map<string, number>();
  let timed = 0;
  let last90 = 0;
  for (const r of rows) {
    const plain = /^\d{4}-\d\d-\d\d$/.test(r.day);
    const t = Date.parse(/ /.test(r.day) ? `${r.day.replace(' ', 'T')}Z` : r.day);
    if (Number.isNaN(t)) continue;
    const s = plain ? r.day : local(t);
    const wd = (new Date(s.slice(0, 10)).getUTCDay() + 6) % 7;
    weekdays[wd]++;
    months.set(s.slice(0, 7), (months.get(s.slice(0, 7)) || 0) + 1);
    if (Date.now() - t < 90 * 864e5) last90++;
    if (!plain) { grid[wd][Number(s.slice(-2))]++; timed++; }
  }
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const max = Math.max(1, ...grid.flat());
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
  const hourly = Array.from({ length: 24 }, (_, h) => grid.reduce((n, d) => n + d[h], 0));
  const bestDay = weekdays.indexOf(Math.max(...weekdays));
  const bestHour = hourly.indexOf(Math.max(...hourly));
  const month = dayKeyer(tz)(new Date()).slice(0, 7);
  const lastMonths = Array.from({ length: 24 }, (_, i) => { const d = new Date(`${month}-01`); d.setUTCMonth(d.getUTCMonth() - 23 + i); return d.toISOString().slice(0, 7); });
  const stat = (big: string, small: string) => `<div class="flex flex-col-reverse gap-0.5"><dt class="text-sm text-muted-foreground">${small}</dt><dd class="m-0 text-2xl font-semibold tracking-tight">${big}</dd></div>`;
  const select = patterns.filters.length
    ? `<form method="get" action="${base}" class="flex items-center gap-2"><input type="hidden" name="view" value="patterns">
        <select name="by" aria-label="Show" data-autosubmit class="${SELECT_CLASS} bg-card w-auto! max-w-72"><option value="">All entries</option>${patterns.filters.map((x: any) => `<optgroup label="${escapeHtml(x.label)}">${x.values.slice(0, 40).map(([val, n]: any) => `<option value="${escapeHtml(`${x.name}:${val}`)}"${filter === x && val === value ? ' selected' : ''}>${escapeHtml(String(val).slice(0, 60))} (${n})</option>`).join('')}</optgroup>`).join('')}</select>
        <noscript>${button({ label: 'Show', variant: 'outline' })}</noscript></form>`
    : '';
  if (!rows.length) return `${select}<p class="border border-border bg-card p-5 text-muted-foreground">Nothing published yet.</p>`;
  return `<div class="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
      <dl class="m-0 flex flex-wrap gap-x-10 gap-y-4">${stat(count(rows.length), 'published')}${stat((last90 / (90 / 7)).toFixed(1), 'a week, last 90 days')}${stat(names[bestDay], `busiest day, ${Math.round((weekdays[bestDay] / rows.length) * 100)}%`)}${timed ? stat(hh(bestHour), 'busiest hour') : ''}</dl>
      ${select}
    </div>
    ${timed ? `<section class="border border-border bg-card shadow-xs p-5 flex flex-col gap-4"><h3 class="text-base font-semibold">Day and hour</h3>
      <div class="flex flex-col gap-0.5" role="img" aria-label="${names.map((d, i) => `${d} ${weekdays[i]}`).join(', ')}">
        ${grid.map((row, d) => `<div class="flex items-center gap-0.5"><span class="w-9 @lg:w-24 shrink-0 text-xs text-muted-foreground"><span class="@lg:hidden">${names[d].slice(0, 3)}</span><span class="@max-lg:hidden">${names[d]}</span></span>${row.map((n: number, h: number) => `<span class="group relative flex-1 h-7 bg-muted"><span class="absolute inset-0 bg-primary" style="opacity:${n ? (0.1 + 0.9 * Math.sqrt(n / max)).toFixed(2) : 0}"></span><span class="absolute z-10 bottom-full mb-1 ${h > 17 ? 'right-0' : 'left-0'} hidden group-hover:block pointer-events-none whitespace-nowrap bg-foreground text-background text-xs px-2 py-1">${names[d]} ${hh(h)}: ${n}</span></span>`).join('')}<span class="w-10 shrink-0 text-right text-xs tabular-nums">${count(weekdays[d])}</span></div>`).join('')}
        <div class="flex gap-0.5 text-xs text-muted-foreground tabular-nums"><span class="w-9 @lg:w-24 shrink-0"></span>${hourly.map((_, h) => `<span class="flex-1 min-w-0 whitespace-nowrap">${h % 6 ? '' : hh(h)}</span>`).join('')}<span class="w-10 shrink-0"></span></div>
      </div></section>` : ''}
    <section class="border border-border bg-card shadow-xs p-5 flex flex-col gap-2"><h3 class="text-base font-semibold">By month</h3>${bars(lastMonths.map((m, i) => ({ n: months.get(m) || 0, label: i % 6 ? '' : dayText(`${m}-01`, { month: 'short', year: 'numeric' }), tip: `${dayText(`${m}-01`, { month: 'long', year: 'numeric' })}: ${count(months.get(m) || 0)}` })), { height: 'h-40', name: 'Published by month' })}</section>`;
}

// ---- Collections ----------------------------------------------------------

const STATES = [['published', 'Published'], ['scheduled', 'Scheduled'], ['draft', 'Drafts']];

export function collectionsPage({ user, projects, project, collections, upcoming = [], tz = 'UTC', notice: pageNotice }: any): string {
  const base = `/admin/projects/${project.slug}/collections`;
  const key = dayKeyer(tz);
  const today = key(new Date());

  const twoWeeks = addDays(today, 14);
  const ahead = (c: any) => {
    const days = c.scheduled.map(key).filter((k: string) => k < twoWeeks);
    const free = 14 - new Set(days).size;
    return `<p class="text-sm text-muted-foreground">Next 14 days: ${days.length || 'nothing'} going live${days.length && free ? `, ${plural(free, 'free day')}` : ''}. <a class="text-link" href="${base}/${c.slug}?view=calendar">Calendar</a></p>`;
  };

  const cards = collections.map((c: any) => {
    const used = STATES.filter(([s]) => c.counts[s]);
    return `<section class="border border-border bg-card shadow-xs p-5 flex flex-col gap-4">
      <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h2 class="text-lg font-semibold"><a class="text-foreground no-underline hover:text-link" href="${base}/${c.slug}">${escapeHtml(c.name)}</a></h2>
        <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm">${used.map(([s, label]) => `<a class="flex items-center gap-2 text-foreground no-underline hover:underline" href="${base}/${c.slug}?status=${s}"><span class="size-3 ${STATE_FILL[s]}"></span><span class="font-mono tabular-nums font-semibold">${c.counts[s]}</span>${label.toLowerCase()}</a>`).join('') || '<span class="text-muted-foreground">No entries yet</span>'}</div>
      </div>
      ${used.length > 1 ? `<div class="flex gap-0.5 h-3" aria-hidden="true">${used.map(([s]) => `<span class="${STATE_FILL[s]}" style="flex: ${Math.max(c.counts[s], c.counts.total * 0.02)}"></span>`).join('')}</div>` : ''}
      ${c.scheduled.length ? ahead(c) : ''}
    </section>`;
  }).join('\n');

  const next = upcoming.length
    ? `<section class="border border-border bg-card shadow-xs px-5 pt-4 pb-2">
        <h2 class="text-base font-semibold">Next to go live</h2>
        <ul class="list-none m-0 p-0 divide-y divide-border">${upcoming.map((e: any) => {
          const k = key(e.published_at);
          return `<li class="py-2.5 flex items-baseline gap-4">
            <span class="w-14 shrink-0 tabular-nums text-sm text-muted-foreground">${dayText(k, { day: 'numeric', month: 'short' })}</span>
            <a class="flex-1 min-w-0 text-foreground font-medium no-underline hover:text-link" href="${base}/${e.collection.slug}/${e.slug}">${escapeHtml(e.label)}</a>
            <span class="text-sm text-muted-foreground @max-lg:hidden">${escapeHtml(e.collection.name)}, ${inDays(dayDiff(k, today))}</span>
          </li>`;
        }).join('')}</ul>
      </section>`
    : '';

  return layout({
    title: `Content · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Content', addPopover({
        label: 'New collection',
        action: base,
        children: `
        ${field({ label: 'Name', name: 'name', required: true, placeholder: 'Posts' })}
        ${button({ label: 'Create collection' })}
      `,
      }))}
      ${cards || '<p class="border border-border bg-card shadow-xs p-5 text-sm text-muted-foreground">No collections yet. Create one with the + button, for example Posts or Pages.</p>'}
      ${next}
    `,
  });
}

// Entries as a list with status tabs, or as a month calendar (month is set), or
// one calendar day (day is set).
export function trashPage({ user, projects, project, collection, items }: any): string {
  const base = `/admin/projects/${project.slug}/collections/${collection.slug}`;
  const rows = items.map((r: any) => `<li class="flex items-center gap-3 px-4 py-2.5">
      <span class="flex-1 min-w-0"><span class="block truncate font-medium">${escapeHtml(r.label)}</span><span class="text-sm text-muted-foreground">Deleted ${timeAgo(r.deleted_at)}</span></span>
      <form method="post" action="${base}/trash/restore"><input type="hidden" name="id" value="${r.id}">${button({ label: 'Restore', variant: 'outline', small: true, attrs: `aria-label="Restore ${escapeHtml(r.label)}"` })}</form>
    </li>`).join('');
  return layout({
    title: `Trash: ${collection.name}`,
    user,
    projects,
    project,
    body: `${pageHeader('Trash', '', { label: collection.name, href: base })}
      <p class="text-sm text-muted-foreground">Deleted entries are kept for 30 days.</p>
      ${rows ? `<ul class="border border-border bg-card divide-y divide-border">${rows}</ul>` : '<p class="text-sm">The trash is empty.</p>'}`,
  });
}

export function collectionPage({ trashed = 0, user, projects, project, collection, entries, counts, scheduled = [], tz = 'UTC', page = 1, totalPages = 1, q = '', status = '', day = '', month = '', patterns = null, drafts = [], notice: pageNotice }: any): string {
  const base = `/admin/projects/${project.slug}/collections/${collection.slug}`;
  const href = (o: Record<string, string | number>) => {
    const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString();
    return escapeHtml(s ? `${base}?${s}` : base);
  };
  const key = dayKeyer(tz);
  const today = key(new Date());

  const tabs = [['', 'All'], ...STATES].map(([s, label]) => {
    const on = status === s;
    return `<a href="${href({ q, status: s })}"${on ? ' aria-current="page"' : ''} class="flex items-center gap-1 @lg:gap-1.5 px-1.5 @lg:px-3 h-11 -mb-px border-b-2 text-sm no-underline whitespace-nowrap ${FOCUS_RING} -outline-offset-2 ${on ? 'border-primary text-foreground font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground'}">${label}<span class="font-mono tabular-nums text-xs px-1.5 py-0.5 @max-lg:px-1 ${on ? 'bg-primary text-primary-foreground' : 'bg-muted'}">${counts[s || 'total']}</span></a>`;
  }).join('');

  const title = (e: any) => `<a class="text-foreground font-medium no-underline hover:text-link break-words" href="${base}/${e.slug}">${escapeHtml(entryLabel(e, collection))}</a>`;
  const editedTag = (e: any) => (e.edited ? '<span class="ml-2 inline-block border border-primary px-1.5 text-xs text-link whitespace-nowrap">Edited, not live</span>' : '');
  let prev = '';
  const byDay = (e: any) => {
    const k = key(e.published_at);
    const gap = prev && !q ? dayDiff(k, prev) - 1 : 0;
    const same = k === prev;
    prev = k;
    return `${gap > 0 ? `<li class="flex items-center gap-3 px-4 py-1.5 text-xs text-muted-foreground"><span class="w-16 @lg:w-24 border-t border-dashed border-muted-foreground/60"></span>${plural(gap, 'empty day')}</li>` : ''}
      <li class="flex items-baseline gap-3 px-4 py-3 hover:bg-muted/50">
        <input type="checkbox" form="move-form" name="entry" value="${escapeHtml(e.slug)}" aria-label="Select ${escapeHtml(entryLabel(e, collection))}" class="size-4 shrink-0 self-center accent-primary">
        <span class="w-16 @lg:w-24 shrink-0 text-sm${same ? ' invisible' : ''}"><b class="font-semibold @max-lg:hidden">${dayText(k, { weekday: 'short' })}</b> ${dayText(k, { day: 'numeric', month: 'short' })}</span>
        <span class="flex-1 min-w-0">${title(e)}${editedTag(e)}</span>
        <span class="text-sm text-muted-foreground">${clock(e.published_at)}</span>
      </li>`;
  };
  const byEdit = (e: any) => {
    const s = entryState(e.status, e.published_at);
    const at = s === 'scheduled' ? key(e.published_at) : dayOf(postDate(e), key);
    const date = at ? dayText(at, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const when = s === 'draft' ? `Draft, edited ${timeAgo(e.updated_at)}` : `${s === 'scheduled' ? 'Scheduled for' : 'Published'} ${date}, edited ${timeAgo(e.updated_at)}`;
    return `<li class="flex items-baseline gap-3 px-4 py-3 hover:bg-muted/50">
      <span class="size-3 shrink-0 ${STATE_FILL[s]}" aria-hidden="true"></span>
      <span class="flex-1 min-w-0 flex flex-col gap-0.5 @2xl:flex-row @2xl:items-baseline @2xl:justify-between @2xl:gap-4"><span>${title(e)}${editedTag(e)}</span><span class="text-sm text-muted-foreground @2xl:whitespace-nowrap">${when}</span></span>
    </li>`;
  };
  const filtered = q || status || day;
  const empty = q
    ? `Nothing matches "${escapeHtml(q)}".`
    : day ? (day < today ? 'Nothing was published on this day.' : 'Nothing goes live on this day.') : status ? 'No entries with this status.' : 'No entries yet.';
  const heading = day
    ? dayText(day, { weekday: 'long', day: 'numeric', month: 'long' })
    : status ? STATES.find(([s]) => s === status)![1] : 'Latest edits';

  // Shift the ticked entries by whole days.
  const mover = status === 'scheduled' && entries.length
    ? `<form id="move-form" method="post" action="${base}/schedule/move" class="flex flex-wrap items-center gap-2 text-sm">
        <label class="flex items-center gap-2 mr-2 h-9"><input type="checkbox" data-select-all class="size-4 accent-primary"> ${totalPages > 1 ? `Select these ${entries.length}` : 'Select all'}</label>
        <span class="text-muted-foreground">Move</span>
        <input type="number" name="days" min="1" max="365" value="1" required aria-label="Days" class="${INPUT_CLASS} w-16! bg-card">
        <select name="direction" aria-label="Direction" class="${SELECT_CLASS} w-auto! bg-card"><option value="later">days later</option><option value="earlier">days earlier</option></select>
        ${button({ label: 'Move', variant: 'outline', attrs: 'data-move-button' })}
      </form>`
    : '';

  // Put a draft on the chosen day, at the time the queue already uses.
  const today0 = day && day >= today;
  const usualTime = scheduled.length ? timeOfDay(scheduled.at(-1), tz) : '09:00';
  const filler = !today0 ? '' : drafts.length
    ? `<form method="post" action="${base}/schedule/add" class="border border-border bg-card shadow-xs p-4 flex flex-wrap items-end gap-3">
        <label class="flex flex-col gap-1.5 text-sm flex-1 min-w-48"><span class="font-medium">Schedule a draft</span>
          <select name="entry" required class="${SELECT_CLASS}">${drafts.map((d: any) => `<option value="${escapeHtml(d.slug)}">${escapeHtml(entryLabel(d, collection))}</option>`).join('')}</select></label>
        <label class="flex flex-col gap-1.5 text-sm"><span class="font-medium">Goes live</span>
          <input type="datetime-local" name="publish_at" required value="${day}T${usualTime}" data-local-to-utc class="${INPUT_CLASS}"></label>
        ${button({ label: 'Schedule' })}
      </form>`
    : `<p class="text-sm text-muted-foreground">No drafts to schedule. <a class="text-link" href="${base}/new">Write a new entry</a></p>`;

  const list = `<div class="flex flex-col gap-3 min-w-0">
    <h2 class="text-base font-semibold">${heading}</h2>
    ${filler}
    ${mover}
    <div class="border border-border bg-card shadow-xs">
      ${entries.length
        ? `<ul class="list-none m-0 p-0 divide-y divide-border">${entries.map(status === 'scheduled' ? byDay : byEdit).join('\n')}</ul>`
        : `<p class="p-4 text-sm text-muted-foreground">${empty}${filtered && !day ? ` <a class="text-link" href="${base}">Show all entries</a>` : ''}</p>`}
    </div>
    ${trashed ? `<p class="text-sm"><a class="text-muted-foreground hover:text-link" href="${base}?view=trash">Trash (${trashed})</a></p>` : ''}
    ${totalPages > 1 ? `<div class="flex items-center justify-between gap-4 text-sm text-muted-foreground">
      <span>Page ${page} of ${totalPages}</span>
      <div class="flex gap-4">
        ${page > 1 ? `<a class="text-link no-underline hover:underline" href="${href({ q, status, page: page - 1 })}">Previous</a>` : ''}
        ${page < totalPages ? `<a class="text-link no-underline hover:underline" href="${href({ q, status, page: page + 1 })}">Next</a>` : ''}
      </div>
    </div>` : ''}
  </div>`;

  const view = (label: string, i: string, url: string, on: boolean) => `<a href="${url}"${on ? ' aria-current="page"' : ''} class="flex items-center gap-1.5 px-3 h-8 text-sm no-underline ${FOCUS_RING} ${on ? 'bg-foreground text-background font-medium' : 'text-muted-foreground hover:text-foreground'}">${icon(i)}${label}</a>`;
  const step = (m: string, label: string, sign: string) => `<a href="${base}?view=calendar&amp;month=${m}" aria-label="${label}" class="grid place-items-center size-9 text-foreground no-underline border border-border bg-card hover:bg-accent ${FOCUS_RING}">${sign}</a>`;
  const left = patterns ? '<h2 class="text-lg font-semibold pb-3">When you publish</h2>' : month
    ? `<div class="flex items-center gap-3 pb-2">
        <div class="flex gap-1">${step(addDays(`${month}-01`, -1).slice(0, 7), 'Previous month', '&larr;')}${step(addDays(`${month}-01`, 32).slice(0, 7), 'Next month', '&rarr;')}</div>
        <h2 class="text-lg font-semibold">${dayText(`${month}-01`, { month: 'long', year: 'numeric' })}</h2>
        ${month === today.slice(0, 7) ? '' : `<a class="text-sm text-link" href="${base}?view=calendar">Today</a>`}
      </div>`
    : day
      ? `<a class="pb-3 text-sm text-link" href="${base}?view=calendar&amp;month=${day.slice(0, 7)}">&larr; ${dayText(day, { month: 'long', year: 'numeric' })}</a>`
      : `<nav aria-label="Filter by status" class="flex overflow-x-auto overflow-y-hidden max-w-full">${tabs}</nav>`;

  return layout({
    title: `${collection.name} · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader(collection.name, `<a href="${base}?view=fields" class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} no-underline">Fields</a><a href="${base}/new" class="${BUTTON_BASE} ${BUTTON_VARIANTS.default} no-underline">+ New entry</a>`, { label: 'Content', href: `/admin/projects/${project.slug}/collections` })}
      <div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-border">
        ${left}
        <div class="flex items-center gap-3 pb-2 @max-2xl:w-full @max-2xl:order-first @max-2xl:pb-0">
          ${month || day || patterns ? '' : `<form method="get" action="${base}" role="search" class="w-64 @max-2xl:w-auto @max-2xl:flex-1">
            ${status ? `<input type="hidden" name="status" value="${status}">` : ''}
            <input type="search" name="q" value="${escapeHtml(q)}" aria-label="Search entries" placeholder="Search entries&hellip;" class="${INPUT_CLASS} bg-card">
          </form>`}
          <nav aria-label="View" class="flex shrink-0 border border-border bg-card p-0.5 @max-2xl:ml-auto">${view('List', 'list', base, !month && !day && !patterns)}${view('Calendar', 'calendar', `${base}?view=calendar`, !!month)}${view('Patterns', 'chart', `${base}?view=patterns`, !!patterns)}</nav>
        </div>
      </div>
      ${patterns ? patternView({ base, patterns, tz }) : month ? calendar({ base, month, entries, tz }) : list}
    `,
  });
}

// Schema side of a collection: fields, revision policy, delete.
export function collectionFieldsPage({ user, projects, project, collection, fieldTypes, collections = [], fieldUsage = {}, notice: pageNotice }: any): string {
  const base = `/admin/projects/${project.slug}/collections/${collection.slug}`;
  const gripIcon = `<svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true"><circle cx="2.5" cy="3" r="1.5"/><circle cx="7.5" cy="3" r="1.5"/><circle cx="2.5" cy="8" r="1.5"/><circle cx="7.5" cy="8" r="1.5"/><circle cx="2.5" cy="13" r="1.5"/><circle cx="7.5" cy="13" r="1.5"/></svg>`;

  // Small labeled input for the per-field options editor. Placeholders show
  // the conventional default for each limit; empty means "no constraint".
  const opt = (f: any, name: string, label: string, { type = 'text', placeholder = '' } = {}) =>
    `<label class="flex flex-col gap-1 text-xs">
      <span class="font-medium text-muted-foreground">${label}</span>
      <input type="${type}" name="${name}" value="${f[name] !== undefined ? escapeHtml(f[name]) : ''}" placeholder="${escapeHtml(placeholder)}" class="${INPUT_CLASS} h-8">
    </label>`;

  const fieldEditor = (f: any) => {
    const typeSel = fieldTypes
      .map((t: string) => `<option value="${t}"${t === f.type ? ' selected' : ''}>${t}</option>`)
      .join('');
    const textish = f.type === 'text' || f.type === 'markdown' || f.type === 'image';
    const constraints = f.type === 'number'
      ? `${opt(f, 'min', 'Min', { type: 'number' })}${opt(f, 'max', 'Max', { type: 'number' })}${opt(f, 'step', 'Step', { placeholder: 'any' })}`
      : f.type === 'date'
        ? `${opt(f, 'min', 'Earliest', { placeholder: 'YYYY-MM-DD' })}${opt(f, 'max', 'Latest', { placeholder: 'YYYY-MM-DD' })}`
        : textish
          ? `${opt(f, 'minlength', 'Min length', { type: 'number', placeholder: '0' })}${opt(f, 'maxlength', 'Max length', { type: 'number', placeholder: f.type === 'text' ? '280' : '100000' })}${f.type === 'text' ? opt(f, 'pattern', 'Pattern (regex)', { placeholder: '.*' }) : ''}${f.type === 'image' ? opt(f, 'accept', 'Accept', { placeholder: 'image/*' }) : ''}`
          : '';
    const relationTargets = collections
      .map((c: any) => `<option value="${escapeHtml(c.slug)}"${c.slug === f.collection ? ' selected' : ''}>${escapeHtml(c.name)}</option>`)
      .join('');
    // Always rendered (admin.js shows it when the type is relation), so
    // switching a field to relation is one save, not two.
    const relationOpts = `<label class="flex flex-col gap-1 text-xs" data-relation-only>
          <span class="font-medium text-muted-foreground">Target collection</span>
          <select name="collection" class="${SELECT_CLASS} h-8">
            <option value="">Choose one&hellip;</option>
            ${relationTargets}
          </select>
        </label>
        <label class="flex items-center gap-2 text-xs font-medium text-muted-foreground self-end pb-2" data-relation-only>
          <input type="checkbox" name="multiple" value="1"${f.multiple ? ' checked' : ''} class="size-3.5 accent-primary"> Allow multiple
        </label>`;
    const counterOpts = `<label class="flex flex-col gap-1 text-xs"${f.type === 'counter' || f.type === 'countermap' ? '' : ' hidden'} data-counter-only>
          <span class="font-medium text-muted-foreground">Vote access</span>
          <select name="access" class="${SELECT_CLASS} h-8">
            <option value="public"${f.access === 'key' ? '' : ' selected'}>Public (one vote per visitor)</option>
            <option value="key"${f.access === 'key' ? ' selected' : ''}>Private (write API key required)</option>
          </select>
          <span class="font-normal text-muted-foreground">Server-managed totals, not entry data. Public: one vote per visitor per 24h.</span>
        </label>${f.type === 'countermap' ? opt(f, 'maxKeys', 'Max keys', { type: 'number', placeholder: '64' }) : ''}`;
    return `<form method="post" action="${base}/fields/update" class="grid grid-cols-2 gap-3 border-b border-border bg-muted/50 px-4 py-4">
      <input type="hidden" name="field" value="${escapeHtml(f.name)}">
      ${opt(f, 'label', 'Label')}
      <label class="flex flex-col gap-1 text-xs">
        <span class="font-medium text-muted-foreground">Type</span>
        <select name="type" class="${SELECT_CLASS} h-8">${typeSel}</select>
      </label>
      ${opt(f, 'help', 'Help text', { placeholder: 'Shown under the input' })}
      ${opt(f, 'placeholder', 'Placeholder')}
      ${f.type === 'boolean' || f.type === 'relation' ? '' : opt(f, 'default', 'Default value')}
      ${constraints}
      ${relationOpts}
      ${counterOpts}
      <label class="col-span-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <input type="checkbox" name="required" value="1"${f.required ? ' checked' : ''} class="size-3.5 accent-primary"> Required
      </label>
      <label class="col-span-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <input type="checkbox" name="unique" value="1"${f.unique ? ' checked' : ''} class="size-3.5 accent-primary"> Unique, no two entries can have the same value
      </label>
      <label class="col-span-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <input type="checkbox" name="force" value="1" class="size-3.5 accent-primary"> Save even if existing entries break this rule
      </label>
      <div class="col-span-2">${button({ label: 'Save field', small: true })}</div>
    </form>`;
  };

  // Plain-language uniqueness read for a field's stored values.
  const uniqDesc = (u: any) => {
    if (!u || u.filled === 0) return 'no entries have a value';
    if (u.distinct === u.filled) return 'every value is unique';
    if (u.distinct === 1) return 'all share one value';
    return `${u.distinct} distinct values`;
  };

  const fieldRows = collection.fields
    .map(
      (f: any) => {
        const u = fieldUsage[f.name] || { total: 0, filled: 0, distinct: 0 };
        const delMsg = `Delete field "${f.label}" (${f.name})? ${u.filled} of ${u.total} entries have a value (${uniqDesc(u)}). This cannot be undone and is not stored as a revision.`;
        return `<div draggable="true" data-field="${escapeHtml(f.name)}" class="bg-card">
        <div class="flex items-center gap-3 border-b border-border px-3 py-2 text-sm cursor-grab">
          <span class="text-muted-foreground shrink-0" aria-hidden="true">${gripIcon}</span>
          <div class="flex-1 min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="font-medium">${escapeHtml(f.label)}</span>
          <code class="text-muted-foreground">${escapeHtml(f.name)}</code>
          <span class="text-muted-foreground">${escapeHtml(f.type)}</span>
          ${f.required ? '<span class="text-xs font-medium text-primary-foreground bg-primary px-1.5 py-0.5">required</span>' : ''}
          ${f.unique ? '<span class="text-xs font-medium text-primary-foreground bg-primary px-1.5 py-0.5">unique</span>' : ''}
          <span class="text-xs text-muted-foreground" title="${escapeHtml(uniqDesc(u))}">${u.filled}/${u.total} filled</span></div>
          <button type="button" data-field-edit class="text-xs text-link hover:underline cursor-pointer bg-transparent border-0 p-0">Edit</button>
          <form method="post" action="${base}/fields/remove" data-confirm="delete-field" data-confirm-message="${escapeHtml(delMsg)}">
            <input type="hidden" name="field" value="${escapeHtml(f.name)}">
            ${button({ label: 'Remove', variant: 'ghost', small: true })}
          </form>
        </div>
        <div data-field-editor hidden>${fieldEditor(f)}</div>
      </div>`;
      },
    )
    .join('\n');

  const archivedFieldRows = (collection.archived_fields || [])
    .map(
      (f: any) => `<div class="flex flex-wrap items-center gap-3 border-b border-border last:border-b-0 px-3 py-2 text-sm">
        <span class="font-medium">${escapeHtml(f.label)}</span>
        <code class="text-muted-foreground">${escapeHtml(f.name)}</code>
        <span class="text-muted-foreground">${escapeHtml(f.type)}</span>
        <span class="text-xs text-muted-foreground">removed ${f.removed_at ? dayText(String(f.removed_at).slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }) : ''}</span>
        <form method="post" action="${base}/fields/restore" class="ml-auto flex items-center gap-2">
          <input type="hidden" name="field" value="${escapeHtml(f.name)}">
          <label class="flex items-center gap-1 text-xs text-muted-foreground">
            <input type="checkbox" name="force" value="1" class="size-3.5 accent-primary"> Restore even if existing entries break its rules
          </label>
          ${button({ label: 'Restore', variant: 'ghost', small: true })}
        </form>
      </div>`,
    )
    .join('\n');

  // The system writes these on every entry; showing them here stops people
  // from adding redundant custom copies (their names are reserved anyway).
  const builtinFieldRows = [
    { name: 'slug', type: 'text', note: 'public id in API URLs, editable on each entry' },
    { name: 'updated_at', type: 'datetime', note: 'set automatically on save' },
    { name: 'published_at', type: 'datetime', note: 'set automatically on publish' },
  ]
    .map(
      (f) => `<div class="flex flex-wrap items-center gap-x-3 border-b border-border last:border-b-0 px-3 py-2 text-sm">
        <code class="text-muted-foreground">${f.name}</code>
        <span class="text-muted-foreground">${f.type}</span>
        <span class="text-xs text-muted-foreground">${f.note}</span>
        
      </div>`,
    )
    .join('\n');

  const initialOrder = collection.fields.map((f: any) => f.name).join(',');

  const typeOptions = fieldTypes.map((t: string) => `<option value="${t}">${t}</option>`).join('');

  return layout({
    title: `${collection.name} fields · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Fields', `          ${addPopover({
            label: 'Add field',
            action: `${base}/fields/add`,
            children: `
            ${field({ label: 'Field label', name: 'label', required: true, placeholder: 'Body' })}
            ${field({ label: 'Field id', name: 'name', placeholder: 'auto from label', help: 'The data key in the API. Leave empty to derive it from the label.' })}
            <label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium text-foreground">Type</span>
              <select name="type" class="${SELECT_CLASS}">${typeOptions}</select>
            </label>
            <label class="flex flex-col gap-1.5 text-sm" data-counter-only hidden>
              <span class="font-medium text-foreground">Vote access</span>
              <select name="access" class="${SELECT_CLASS}">
                <option value="public">Public (one vote per visitor)</option>
                <option value="key">Private (write API key required)</option>
              </select>
              <span class="font-normal text-xs text-muted-foreground">Server-managed totals, not entry data. Public: one vote per visitor per 24h.</span>
            </label>
            <label class="flex items-center gap-2 text-sm font-medium text-foreground">
              <input type="checkbox" name="required" value="1" class="size-3.5 accent-primary"> Required
            </label>
            <label class="flex items-center gap-2 text-sm font-medium text-foreground">
              <input type="checkbox" name="unique" value="1" class="size-3.5 accent-primary"> Unique
            </label>
            <label class="flex items-center gap-2 text-sm font-medium text-foreground force-reveal">
              <input type="checkbox" name="force" value="1" class="size-3.5 accent-primary"> Save even if existing entries break this rule
            </label>
            ${button({ label: 'Add field' })}
          `,
          })}`, { label: collection.name, href: base })}
      <p class="text-sm text-muted-foreground">Drag to reorder. The first field names the entry in lists.</p>

      <div class="flex flex-col gap-3">
        <div class="border border-border bg-card shadow-xs" data-field-list>
          ${fieldRows || '<p class="p-3 text-muted-foreground italic text-sm m-0">No fields yet. Add a markdown body or more with the + button.</p>'}
          <form method="post" action="${base}/fields/reorder" data-reorder-form data-initial="${escapeHtml(initialOrder)}" hidden>
            <input type="hidden" name="order" value="">
          </form>
        </div>
        <details class="border border-border bg-card shadow-xs">
          <summary class="cursor-pointer px-3 py-2 text-sm text-muted-foreground">Built-in fields (3)</summary>
          ${builtinFieldRows}
        </details>
        ${archivedFieldRows ? `<details class="border border-border bg-card shadow-xs">
          <summary class="cursor-pointer px-3 py-2 text-sm text-muted-foreground">Archived fields (${(collection.archived_fields || []).length}), removed but restorable</summary>
          ${archivedFieldRows}
        </details>` : ''}
      </div>

      ${settingsSection('Revisions', 'Old versions of each entry, kept for up to 15 days.', `
        <form method="post" action="${base}/revisions" class="flex flex-wrap items-end gap-3">
          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium text-foreground">Keep per entry</span>
            <select name="revisions_keep" class="${SELECT_CLASS}">
              <option value=""${collection.revisions_keep == null ? ' selected' : ''}>Default (keep ${REVISIONS_KEEP})</option>
              <option value="0"${collection.revisions_keep === 0 ? ' selected' : ''}>Off (no revisions)</option>
              <option value="5"${collection.revisions_keep === 5 ? ' selected' : ''}>Keep 5</option>
              <option value="20"${collection.revisions_keep === 20 ? ' selected' : ''}>Keep 20</option>
            </select>
          </label>
          ${button({ label: 'Save', variant: 'outline' })}
        </form>
      `)}

      ${dangerDetails({
        summary: 'Delete collection',
        description: 'Deletes this collection, every entry in it and its trash. This cannot be undone.',
        children: card({
          action: `${base}/delete`,
          extraClass: 'border-destructive/50',
          dataConfirm: 'delete-collection',
          children: `
          ${field({ label: 'Type the collection slug to confirm', name: 'confirm', required: true, placeholder: collection.slug })}
          ${button({ label: 'Delete collection', variant: 'destructive' })}
        `,
        }),
      })}
    `,
  });
}

function statusBadge(status: string): string {
  const cls =
    status === 'published'
      ? 'bg-accent text-accent-foreground border-transparent'
      : status === 'scheduled'
      ? 'bg-card text-primary border-primary'
      : 'bg-muted text-muted-foreground border-border';
  return `<span class="inline-flex items-center border px-2 py-0.5 text-xs font-medium ${cls}">${escapeHtml(status)}</span>`;
}

// ---- Entry editor ---------------------------------------------------------

// Content-facing media URL: the storage's custom domain when set, the app
// serve route otherwise. Never couples S3 URLs to the project slug.
function mediaUrl(projectSlug: string, key: string, publicBase: string | null = null): string {
  return publicBase ? `${publicBase.replace(/\/+$/, '')}/${key}` : `/media/${projectSlug}/${key}`;
}

function fieldInput(f: any, value: unknown, { media = [], projectSlug = '', publicBase = null, relationOptions = {} }: any = {}): string {
  // New entries prefill the field default; existing values win.
  const v = value ?? f.default ?? '';
  const help = f.help ? `<span class="text-xs text-muted-foreground">${escapeHtml(f.help)}</span>` : '';
  // One label for every branch; required fields carry a quiet marker that
  // matches the native validation the constraint attributes already trigger.
  const lab = `<span class="font-medium text-foreground">${escapeHtml(f.label)}${f.required ? '<span class="text-muted-foreground select-none" aria-hidden="true"> *</span>' : ''}</span>`;
  // Native constraint attributes mirror server-side validateEntryData, so
  // most mistakes are caught before the form ever submits.
  const constraintAttrs = [
    f.required ? 'required' : '',
    f.placeholder ? `placeholder="${escapeHtml(f.placeholder)}"` : '',
    f.minlength ? `minlength="${escapeHtml(f.minlength)}"` : '',
    f.maxlength ? `maxlength="${escapeHtml(f.maxlength)}"` : '',
    f.min !== undefined ? `min="${escapeHtml(f.min)}"` : '',
    f.max !== undefined ? `max="${escapeHtml(f.max)}"` : '',
    f.step ? `step="${escapeHtml(f.step)}"` : '',
    f.pattern ? `pattern="${escapeHtml(f.pattern)}"` : '',
  ].filter(Boolean).join(' ');

  switch (f.type) {
    case 'markdown':
      return `<div class="flex flex-col gap-1.5 text-sm" data-markdown-field data-marked-src="${MARKED_SRC}">
        <div class="flex items-center justify-between">
          ${lab}
          <span class="ml-auto mr-4 text-xs text-muted-foreground tabular-nums" data-word-count></span>
          <button type="button" data-preview-toggle class="text-xs text-link hover:underline cursor-pointer bg-transparent border-0 p-0">Preview</button>
        </div>
        <textarea name="field_${f.name}" class="${TEXTAREA_CLASS} min-h-96 max-h-[75vh] p-4!" rows="18" ${constraintAttrs}>${escapeHtml(v)}</textarea>
        ${help}
        <div data-preview class="typeset border border-border bg-card p-4 hidden"></div>
      </div>`;
    case 'boolean':
      return `<label class="flex items-center gap-2 text-sm">
        <input type="checkbox" name="field_${f.name}" value="1"${v ? ' checked' : ''} class="size-4 accent-primary">
        ${lab}
        ${help}
      </label>`;
    case 'json': {
      const raw = typeof v === 'string' ? v : v === '' ? '' : JSON.stringify(v, null, 2);
      return `<label class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <textarea name="field_${f.name}" class="${TEXTAREA_CLASS} max-h-80" rows="${Math.min(12, raw.split('\n').length + 1)}" placeholder="{ }" spellcheck="false"${f.required ? ' required' : ''}>${escapeHtml(raw)}</textarea>
        ${help}
      </label>`;
    }
    case 'image': {
      const images = media.filter((m: any) => m.mime?.startsWith('image/'));
      const pickerCards = images
        .map((m: any) => {
          const url = m.url ?? mediaUrl(projectSlug, m.key, publicBase);
          const thumb = m.variants?.thumb ? url.replace(m.key, m.variants.thumb) : url;
          return `<button type="button" data-image-set="${escapeHtml(url)}" data-media-name="${escapeHtml(`${m.filename} ${m.folder || ''}`.toLowerCase())}" class="border border-border bg-card p-0 cursor-pointer hover:border-primary" title="${escapeHtml(m.filename)}">
            <img src="${thumb}" alt="${escapeHtml(m.filename)}" loading="lazy" class="h-20 w-full object-cover">
          </button>`;
        })
        .join('');
      return `<div class="flex flex-col gap-1.5 text-sm" data-image-field>
        ${lab}
        <div class="flex gap-2">
          <input type="text" name="field_${f.name}" value="${escapeHtml(v)}" class="${INPUT_CLASS}" ${constraintAttrs}>
          ${popover({
            summary: 'Browse',
            variant: 'outline',
            wrapClass: 'shrink-0',
            panelClass: 'w-96 max-h-80 overflow-y-auto p-3 flex flex-col gap-2',
            children: `
              <input type="search" placeholder="Search images" data-media-search class="${INPUT_CLASS}">
              ${images.length ? `<div class="grid grid-cols-3 gap-2">${pickerCards}</div>` : '<p class="text-xs text-muted-foreground m-0">No images in the media library yet.</p>'}
              <label class="text-xs text-muted-foreground cursor-pointer border-t border-border pt-2">Or upload a new image:
                <input type="file" accept="image/*" data-image-upload="/admin/projects/${escapeHtml(projectSlug)}/media" class="block mt-1 text-xs">
              </label>
            `,
          })}
        </div>
        <img data-image-preview src="${escapeHtml(v)}" alt="" class="max-h-40 w-fit border border-border${v ? '' : ' hidden'}">
        ${help}
      </div>`;
    }
    case 'counter':
      return `<div class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <p class="m-0 text-muted-foreground">Up/down counter, managed by the server (${f.access === 'key' ? 'private, write key' : 'public'}). Totals are read from the API counters endpoint, not edited here.</p>
        ${help}
      </div>`;
    case 'countermap':
      return `<div class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <p class="m-0 text-muted-foreground">Keyed counter map, managed by the server (${f.access === 'key' ? 'private, write key' : 'public'}). Keys are created on first vote, up to ${mapMaxKeys(f)}. Totals are read from the API counters endpoint, not edited here.</p>
        ${help}
      </div>`;
    case 'relation': {
      const opts = relationOptions[f.name] || [];
      const selected = new Set(Array.isArray(v) ? v : v ? [v] : []);
      // A linked entry missing from the option list still needs an option, or
      // saving the form would silently drop the link.
      const known = new Set(opts.map((o: any) => o.slug));
      const missing = [...selected].filter((s) => !known.has(s)).map((s) => ({ slug: s, label: s }));
      const optionTags = [...missing, ...opts]
        .map((o: any) => `<option value="${escapeHtml(o.slug)}"${selected.has(o.slug) ? ' selected' : ''}>${escapeHtml(o.label)}</option>`)
        .join('');
      return `<label class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <select name="field_${f.name}"${f.multiple ? ' multiple size="6"' : ''} class="${SELECT_CLASS}${f.multiple ? ' h-auto' : ''}"${f.required ? ' required' : ''}>
          ${f.multiple ? '' : '<option value="">&mdash;</option>'}
          ${optionTags || '<option value="" disabled>No entries in the target collection yet</option>'}
        </select>
        ${help}
      </label>`;
    }
    case 'number':
      return `<label class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <input type="number" name="field_${f.name}" value="${escapeHtml(v)}" class="${INPUT_CLASS} max-w-56" ${constraintAttrs}>
        ${help}
      </label>`;
    case 'date':
      return `<label class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <input type="date" name="field_${f.name}" value="${escapeHtml(v)}" class="${INPUT_CLASS} max-w-56" ${constraintAttrs}>
        ${help}
      </label>`;
    default: {
      // Plain text fields sometimes hold an image path (e.g. a "cover" field
      // not modeled as the richer `image` type): show a small preview so
      // editing an existing entry doesn't require leaving the page to check it.
      const looksLikeImage = typeof v === 'string' && /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(v);
      return `<label class="flex flex-col gap-1.5 text-sm">
        ${lab}
        <input type="text" name="field_${f.name}" value="${escapeHtml(v)}" class="${INPUT_CLASS}" ${constraintAttrs}>
        ${looksLikeImage ? `<img data-image-preview src="${escapeHtml(v)}" alt="" class="max-h-40 w-fit border border-border">` : ''}
        ${help}
      </label>`;
    }
  }
}

export function entryEditorPage({ user, projects, project, collection, entry, revisions = [], media = [], publicBase = null, relationOptions = {}, draft, version = entry && entryVersion(entry), unsaved = false, notice: pageNotice }: any): string {
  const base = `/admin/projects/${project.slug}/collections/${collection.slug}`;
  const isNew = !entry;
  const action = isNew ? `${base}/new` : `${base}/${entry.slug}`;
  // draft = rejected submission values re-rendered so nothing typed is lost.
  const data = entry?.data ?? draft ?? {};
  const blank = isNew && !draft;

  const fieldInputs = collection.fields
    .map((f: any) => {
      // A user field literally named "slug" shadows the native slug in the
      // API; make the relationship visible instead of leaving it mysterious.
      const withHelp = f.name === 'slug' && !f.help && entry
        ? { ...f, help: `Empty uses the entry slug, "${entry.slug}".` }
        : f;
      const input = fieldInput(withHelp, blank ? undefined : data[f.name] ?? (f.type === 'relation' && f.multiple ? [] : ''), { media, projectSlug: project.slug, publicBase, relationOptions });
      // Short values sit two in a row; text to read or write gets the full width.
      const short = f !== collection.fields[0] && !['markdown', 'json', 'image', 'counter', 'countermap'].includes(f.type)
        && !/excerpt|description|summary/.test(f.name) && String(data[f.name] ?? '').length <= 60 && !/^(https?:)?\/\//.test(String(data[f.name] ?? ''));
      return `<div class="min-w-0${f.type === 'boolean' ? ' self-end pb-2' : ''}${short ? '' : ' @2xl:col-span-2'}">${input}</div>`;
    })
    .join('\n');

  // Show what each revision changed, from-value to to-value, so a revert is
  // deliberate. Deltas store the PREVIOUS value; the resulting ("to") value
  // is reconstructed by walking newest-first from the current draft state.
  // Line-level diff so the modal shows exactly what changed, not the whole
  // field body. LCS over lines, then only changed lines plus a little context
  // are rendered; long unchanged runs collapse to a count.
  const toStr = (v: any) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
  const diffField = (before: any, after: any) => {
    const bs = toStr(before);
    const as = toStr(after);
    if (bs === as) return `<div class="text-xs italic text-muted-foreground px-2 py-1.5 border border-border">(no textual change)</div>`;
    // ponytail: cap at 500 lines/side so LCS stays cheap on huge bodies.
    const a = bs.split('\n').slice(0, 500);
    const b = as.split('\n').slice(0, 500);
    const m = a.length, n = b.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ops: [string, string][] = [];
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) { ops.push(['=', a[i]]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', a[i]]); i++; }
      else { ops.push(['+', b[j]]); j++; }
    }
    while (i < m) { ops.push(['-', a[i++]]); }
    while (j < n) { ops.push(['+', b[j++]]); }
    const CTX = 2;
    const visible = new Array(ops.length).fill(false);
    ops.forEach(([t], k) => { if (t !== '=') for (let d = -CTX; d <= CTX; d++) { const idx = k + d; if (idx >= 0 && idx < ops.length) visible[idx] = true; } });
    let body = '';
    let hidden = 0;
    const flush = () => { if (hidden) { body += `<div class="text-xs italic text-muted-foreground px-2 py-0.5">… ${hidden} unchanged line${hidden === 1 ? '' : 's'}</div>`; hidden = 0; } };
    ops.forEach(([t, line], k) => {
      if (!visible[k]) { hidden++; return; }
      flush();
      const cls = t === '+' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : t === '-' ? 'bg-destructive/10 text-destructive' : 'text-foreground';
      const sign = t === '+' ? '+' : t === '-' ? '-' : ' ';
      body += `<div class="px-2 py-0.5 ${cls}"><span class="select-none opacity-60">${sign} </span>${escapeHtml(line) || '&nbsp;'}</div>`;
    });
    flush();
    return `<pre class="text-xs border border-border max-h-80 overflow-auto whitespace-pre-wrap break-all m-0 py-1">${body}</pre>`;
  };
  let after: Record<string, any> = entry ? { ...entry.data } : {};
  const revisionRows = revisions
    .map((r: any) => {
      const rows = Object.entries(r.changed)
        .filter(([k]) => k !== '__title')
        .map(([field, before]) => `<div class="flex flex-col gap-1">
            <code class="text-xs font-medium">${escapeHtml(field)}</code>
            ${diffField(before, after[field])}
          </div>`)
        .join('');
      // Step the after-state back to before this revision for older entries.
      const next = { ...after };
      for (const [field, before] of Object.entries(r.changed)) {
        if (field === '__title') continue;
        if (before === null || before === undefined) delete next[field];
        else next[field] = before;
      }
      after = next;
      const fields = Object.keys(r.changed).map((k) => (k === '__title' ? 'title' : k)).join(', ');
      const dlgId = `revdiff-${r.id}`;
      return `<li class="flex items-center justify-between gap-2 py-1.5 border-b border-border text-sm">
        <span class="text-muted-foreground min-w-0 truncate">${timeAgo(r.created_at)} · ${escapeHtml(fields)}</span>
        <button type="button" data-open-dialog="${dlgId}" class="shrink-0 text-xs text-link hover:underline cursor-pointer bg-transparent border-0 p-0">Diff</button>
        <dialog id="${dlgId}" class="m-auto w-[min(90vw,640px)] max-h-[85vh] p-0 border border-border bg-card text-card-foreground shadow-lg backdrop:bg-black/50">
          <div class="flex items-center justify-between gap-3 border-b border-border px-4 py-3 sticky top-0 bg-card">
            <span class="text-sm font-medium">Revision · ${timeAgo(r.created_at)}</span>
            <button type="button" data-close-dialog class="text-sm text-muted-foreground hover:text-foreground cursor-pointer bg-transparent border-0 p-0">Close</button>
          </div>
          <div class="flex flex-col gap-4 px-4 py-4 overflow-auto">
            ${rows || '<p class="text-sm text-muted-foreground italic">No field changes recorded.</p>'}
          </div>
          <div class="border-t border-border px-4 py-3 flex justify-end sticky bottom-0 bg-card">
            <form method="post" action="${base}/${entry.slug}/revert">
              <input type="hidden" name="revision_id" value="${r.id}">
              ${button({ label: 'Revert to before this', variant: 'outline', small: true })}
            </form>
          </div>
        </dialog>
      </li>`;
    })
    .join('\n');

  // What the API serves (or would serve after publish) for this entry, so
  // the editor never has to guess what a consumer sees.
  let apiPreviewCard = '';
  let dirty = false; // published entry whose draft differs from what is live
  if (!isNew) {
    const next: Record<string, any> = { published_at: isoUtc(entry.published_at), slug: entry.slug, ...entry.data, updated_at: isoUtc(entry.updated_at) };
    if (!next.slug) next.slug = entry.slug;
    const nextJson = JSON.stringify(next, null, 2);
    let liveJson = null;
    if (entry.status === 'published' && entry.published_data) {
      const live: Record<string, any> = { published_at: isoUtc(entry.published_at), ...entry.published_data, updated_at: isoUtc(entry.updated_at) };
      if (!live.slug) live.slug = entry.slug;
      liveJson = JSON.stringify(live, null, 2);
    }
    dirty = !!(liveJson && liveJson !== nextJson);
    const endpoint = `/api/v1/${project.slug}/${collection.slug}/${entry.slug}`;
    const blocks = liveJson && liveJson !== nextJson
      ? `<span class="text-xs font-medium">Live now</span>${preBlock(liveJson)}
         <span class="text-xs font-medium">After next publish</span>${preBlock(nextJson)}`
      : liveJson
        ? preBlock(liveJson)
        : `<span class="text-xs text-muted-foreground">Not published yet; this is what publish would serve.</span>${preBlock(nextJson)}`;
    apiPreviewCard = `<details class="border border-border bg-card text-card-foreground shadow-xs">
      <summary class="px-5 py-4 text-sm font-medium cursor-pointer ${FOCUS_RING}">API response</summary>
      <div class="px-5 pb-5 flex flex-col gap-4 min-w-0"><code class="text-xs break-all">${escapeHtml(endpoint)}</code>
      ${blocks}</div>
    </details>`;
  }

  const scheduled = !isNew && entryState(entry.status, entry.published_at) === 'scheduled';
  const sidePanel = isNew
    ? ''
    : `<div class="${CARD_CLASS} p-5">
          <div class="flex items-center justify-between">
            <span class="text-sm font-medium">Status</span>
            ${statusBadge(entryState(entry.status, entry.published_at))}
          </div>
          <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            ${scheduled ? `<dt class="text-muted-foreground">Goes live</dt><dd class="m-0 text-right"><time data-utc="${escapeHtml(isoUtc(entry.published_at))}">${escapeHtml(isoUtc(entry.published_at))}</time></dd>` : ''}
            ${entry.published_at && !scheduled ? `<dt class="text-muted-foreground">Published</dt><dd class="m-0 text-right">${timeAgo(entry.published_at)}</dd>` : ''}
            <dt class="text-muted-foreground">Edited</dt><dd class="m-0 text-right">${timeAgo(entry.updated_at)}</dd>
          </dl>
          ${dirty ? '<p class="text-xs font-medium text-primary">Saved changes are not live yet.</p>' : ''}
          ${scheduled || entry.status !== 'published' ? `<form method="post" action="${base}/${entry.slug}/publish" class="flex flex-col gap-2 border-t border-border pt-4"><label class="text-sm font-medium" for="publish_at">${scheduled ? 'New time' : 'Publish later'}</label>
            <input type="datetime-local" id="publish_at" name="publish_at" data-local-to-utc${scheduled ? ` data-value="${escapeHtml(isoUtc(entry.published_at))}"` : ''} class="${INPUT_CLASS}">
            <div class="flex flex-wrap gap-2">${button({ label: scheduled ? 'Change time' : 'Schedule', variant: 'outline', name: 'when', value: 'later' })}
            ${button({ label: 'Publish now', variant: scheduled ? 'outline' : 'default', name: 'when', value: 'now' })}
            ${scheduled ? button({ label: 'Back to draft', variant: 'ghost', attrs: `formaction="${base}/${entry.slug}/unpublish"` }) : ''}</div></form>` : ''}
          ${entry.status === 'published' && !scheduled ? `<div class="flex gap-2 flex-wrap">${dirty ? `<form method="post" action="${base}/${entry.slug}/publish">${button({ label: 'Republish' })}</form>` : ''}<form method="post" action="${base}/${entry.slug}/unpublish">${button({ label: 'Unpublish', variant: 'outline' })}</form></div>` : ''}
          <form method="post" action="${base}/${entry.slug}/delete" data-confirm="delete-entry" class="border-t border-border pt-3 -mb-2"><button type="submit" class="p-0 h-9 text-sm bg-transparent border-0 text-destructive hover:underline cursor-pointer ${FOCUS_RING}">Delete entry</button></form>
        </div>`;
  const slugCard = `<div class="${CARD_CLASS} p-5">
      <label class="flex flex-col gap-1.5 text-sm">
        <span class="font-medium text-foreground">${collection.fields.some((f: any) => f.name === 'slug') ? 'Entry slug' : 'Slug'}</span>
        <input type="text" name="entry_slug" form="entry-form" value="${escapeHtml(entry?.slug ?? '')}" placeholder="auto (random id)" class="${INPUT_CLASS}">
        <span class="text-xs text-muted-foreground">${isNew ? 'Part of the API address. Empty gives a random id.' : 'Changing it breaks links to this entry.'}</span>
      </label>
    </div>`;
  const historyCard = isNew ? '' : `<div class="${CARD_CLASS} p-5 gap-2">
      <span class="text-sm font-medium">Revisions</span>
      <ul class="list-none p-0 m-0">${revisionRows || '<li class="py-1 text-sm text-muted-foreground">None yet. Each save adds one.</li>'}</ul>
    </div>`;

  return layout({
    title: `${isNew ? 'New entry' : entryLabel(entry, collection)} · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      <div class="sticky top-14 md:top-0 z-10 -mx-4 md:-mx-8 px-4 md:px-8 py-3 md:-mt-3 bg-background border-b border-border flex items-center gap-3">
        <div class="flex-1 min-w-0"><p class="text-sm"><a class="text-muted-foreground no-underline hover:text-link" href="${base}">${escapeHtml(collection.name)}</a></p>
          <h1 class="text-lg font-semibold truncate">${isNew ? 'New entry' : escapeHtml(entryLabel(entry, collection))}</h1></div>
        ${isNew ? button({ label: 'Create entry', attrs: 'form="entry-form"' }) : button({ label: 'Save changes', attrs: 'form="entry-form" data-entry-save disabled title="No unsaved changes yet"' })}
      </div>
      <div class="grid grid-cols-1 gap-8 @4xl:grid-cols-[minmax(0,1fr)_320px] items-start">
        <form id="entry-form" method="post" data-unsaved-guard${unsaved ? '="unsaved"' : ''} action="${action}" class="@container min-w-0">
          ${isNew ? '' : `<input type="hidden" name="entry_version" value="${version}">`}
          ${fieldInputs ? `<div class="grid grid-cols-1 gap-x-4 gap-y-5 @2xl:grid-cols-2">${fieldInputs}</div>` : EMPTY(`This collection has no fields yet. <a class="text-link" href="${base}?view=fields">Add fields</a>`)}
        </form>
        <div class="flex flex-col gap-4">${sidePanel}${slugCard}${historyCard}${apiPreviewCard}</div>
      </div>
    `,
  });
}

// ---- API keys -------------------------------------------------------------

function mcpConfig(origin: string, slug: string, key: string): string {
  return JSON.stringify({
    mcpServers: {
      [slug]: {
        type: 'http',
        url: `${origin}/mcp/${slug}`,
        headers: { Authorization: `Bearer ${key}` },
      },
    },
  }, null, 2);
}

// On-page REST reference: what the API serves, every endpoint, and what a
// request needs. Uses the live origin and the project's real collections.
function apiDocs(origin: string, slug: string, collections: any[]): string {
  const listUrl = (c: string) => `${origin}/api/v1/${slug}/${c}`;
  const collectionLinks = collections.length
    ? `<p class="text-sm text-muted-foreground m-0">This project's collections:</p>
      <ul class="list-none p-0 m-0 flex flex-col gap-1">
        ${collections.map((c: any) => `<li><code class="text-xs">${escapeHtml(listUrl(c.slug))}</code></li>`).join('')}
      </ul>`
    : '<p class="text-sm text-muted-foreground m-0">No collections yet. Each collection gets its own endpoint once created.</p>';
  return `<div class="${CARD_CLASS} p-4 flex flex-col gap-3">
    <h2 class="text-sm font-semibold">REST API</h2>
    <p class="text-sm text-muted-foreground m-0">Read-only JSON over HTTPS. It serves <strong>published entries only</strong>: drafts never appear, and publishing materializes a snapshot so reads are cheap. Every request needs a key from this page sent as <code>Authorization: Bearer yn_...</code>. Missing or wrong key: <code>401</code>. Unknown project or collection: <code>404</code>.</p>
    ${collectionLinks}
    <p class="text-sm text-muted-foreground m-0">Responses carry an <code>ETag</code> tied to the project's content version; it changes only when something is published or unpublished. Send it back as <code>If-None-Match</code> to get a free <code>304</code>, so repeated static-site builds cost nothing between publishes.</p>
    ${preBlock(`curl -H "Authorization: Bearer yn_..." \\\n  ${listUrl(collections[0]?.slug || '<collection>')}?limit=10`)}
    <p class="text-sm text-muted-foreground m-0 pt-1 border-t border-border"><a class="underline underline-offset-2" href="/admin/projects/${escapeHtml(slug)}/openapi.json" download>Export the API spec</a> (OpenAPI 3.1) for this project: every endpoint and MCP tool with argument schemas, headers and rate limits. Import it into Postman, Insomnia, Hoppscotch or Swagger UI to browse and try requests (add a key from this page as the bearer token). The same document is served to API clients at <code>/api/v1/${escapeHtml(slug)}/openapi.json</code>. Writes, tool calls and public votes can be rate limited (see Rate limits below); reads never are.</p>
  </div>`;
}

// Endpoint list + request runner, filled in by admin.js from the project's
// OpenAPI document (single source of truth, so this never drifts from the API).
function apiExplorer(slug: string, collections: any[]): string {
  return `<details class="border-t border-border pt-6">
    <summary class="text-base font-semibold cursor-pointer select-none">Endpoints and test requests</summary>
    <div class="flex flex-col gap-3 mt-3">
      <p class="text-sm text-muted-foreground">Pick a row to try it.</p>
    <div data-api-explorer data-spec="/admin/projects/${escapeHtml(slug)}/openapi.json" data-collection="${escapeHtml(collections[0]?.slug || '')}" class="flex flex-col gap-5 text-sm text-muted-foreground">Loading spec...</div>
  </div></details>`;
}

export function apiKeysPage({ user, projects, project, keys, createdKey, createdKeyMcp = false, origin = '', collections = [], rateLimit = 60, counterLimit = 120, notice: pageNotice }: any): string {
  const rows = keys
    .map(
      (k: any) => `<tr class="border-b border-border">
        <td class="p-3 text-sm font-medium">${escapeHtml(k.name)}</td>
        <td class="p-3 text-sm text-muted-foreground">${k.scope === 'write' ? 'Read and write' : 'Read'}</td>
        <td class="p-3 text-sm text-muted-foreground max-md:hidden">${timeAgo(k.created_at)}</td>
        <td class="p-3 text-sm text-muted-foreground max-md:hidden">${k.last_used_at ? timeAgo(k.last_used_at) : 'Never'}</td>
        <td class="p-3">
            <form method="post" action="/admin/projects/${project.slug}/api-keys/${k.id}/mcp" class="flex">
              <input type="hidden" name="mcp" value="${k.mcp ? '0' : '1'}">
              <button type="submit" role="switch" aria-checked="${k.mcp ? 'true' : 'false'}" aria-label="MCP access for ${escapeHtml(k.name)}" title="${k.mcp ? 'MCP on. Click to turn off.' : 'MCP off. Click to turn on.'}" class="relative inline-flex h-5 w-9 shrink-0 items-center border border-input bg-muted p-0.5 cursor-pointer transition-colors aria-checked:bg-primary aria-checked:border-primary focus-visible:outline-2 focus-visible:outline-ring"><span class="block size-3.5 bg-background shadow-xs transition-transform ${k.mcp ? 'translate-x-4' : ''}"></span></button>
            </form>
        </td>
        <td class="p-3 text-right">
            <form method="post" action="/admin/projects/${project.slug}/api-keys/${k.id}/revoke">
              ${button({ label: 'Revoke', variant: 'ghost-destructive', small: true })}
            </form>
        </td>
      </tr>`,
    )
    .join('\n');

  const createdConfig = createdKey ? mcpConfig(origin, project.slug, createdKey) : '';
  const createdBlock = createdKey
    ? `<div class="border border-emerald-600/30 bg-emerald-50 dark:bg-emerald-950/40 p-4 flex flex-col gap-2">
        <p class="text-sm font-medium text-emerald-700 dark:text-emerald-400">Key created. Copy it now, it will not be shown again.</p>
        <code class="text-sm break-all select-all">${escapeHtml(createdKey)}</code>
        ${createdKeyMcp ? `
        <p class="text-sm text-emerald-700 dark:text-emerald-400 m-0">MCP access is enabled. Ready-to-paste <code>.mcp.json</code> with this key:</p>
        ${preBlock(createdConfig)}
        <div><button type="button" data-copy="${escapeHtml(createdConfig)}" class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} h-7 px-2.5 text-xs">Copy config</button></div>
        ` : `<p class="text-sm text-emerald-700 dark:text-emerald-400 m-0">This key works on the REST API only. Create a key with MCP access enabled to use the <code>/mcp</code> endpoint.</p>`}
      </div>`
    : '';

  return layout({
    title: `API keys · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('API keys', addPopover({
        label: 'New key',
        action: `/admin/projects/${project.slug}/api-keys`,
        children: `
        ${field({ label: 'Name', name: 'name', required: true, placeholder: 'astro-build' })}
        ${selectField({
          label: 'Scope',
          name: 'scope',
          options: [
            { value: 'read', label: 'Read (published content)' },
            { value: 'write', label: 'Read + write (editing)' },
          ],
        })}
        ${checkbox({ name: 'mcp', label: 'Enable MCP access (agents connect over the /mcp endpoint)' })}
        ${button({ label: 'Create key' })}
      `,
      }))}
      ${createdBlock}
      ${rows ? tableCard(`<table class="w-full border-collapse">
        ${tableHead([{ label: 'Name' }, { label: 'Access' }, { label: 'Created', extra: 'max-md:hidden' }, { label: 'Last used', extra: 'max-md:hidden' }, { label: 'MCP' }, { label: '' }])}
        <tbody>${rows}</tbody>
      </table>`) : EMPTY('No API keys yet. Create one to read your content.')}
      ${settingsSection('Connect', 'Send the key as <code>Authorization: Bearer &lt;key&gt;</code>. MCP is for AI agents.', `
        <div class="border border-border bg-card shadow-xs divide-y divide-border">
          ${copyRow('REST', `${origin}/api/v1/${project.slug}`)}
          ${copyRow('MCP', `${origin}/mcp/${project.slug}`)}
        </div>
        <a href="/admin/projects/${escapeHtml(project.slug)}/openapi.json" download title="OpenAPI 3.1, for Postman, Insomnia or Swagger UI" class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} no-underline">${icon('download')}Export API spec</a>`)}
      ${settingsSection('Rate limits', 'Requests a minute, 0 is off. Reading content is never limited.', card({
        action: `/admin/projects/${project.slug}/rate-limit`,
        extraClass: '',
        children: `
        <div class="grid gap-4 @4xl:grid-cols-2">
          ${field({ label: 'Writes and agent calls', name: 'rate_limit_per_min', type: 'number', value: String(rateLimit), help: 'For each key' })}
          ${field({ label: 'Votes', name: 'counter_ip_limit_per_min', type: 'number', value: String(counterLimit), help: 'For each visitor' })}
        </div>
        ${button({ label: 'Save' })}`,
      }))}
      ${apiExplorer(project.slug, collections)}
      <details class="border-t border-border pt-6">
        <summary class="text-base font-semibold cursor-pointer select-none">REST and MCP reference</summary>
        <div class="grid gap-6 @4xl:grid-cols-2 items-start mt-3">
          ${apiDocs(origin, project.slug, collections)}
          <div class="${CARD_CLASS} p-4 flex flex-col gap-2">
            <h2 class="text-sm font-semibold">MCP endpoint</h2>
            <p class="text-sm text-muted-foreground">Agents can read and edit this project over MCP at <code>${escapeHtml(origin)}/mcp/${escapeHtml(project.slug)}</code>, using a key created with MCP access enabled. Claude Code <code>.mcp.json</code> (create a key above to get one with the key filled in):</p>
            ${preBlock(mcpConfig(origin, project.slug, 'yn_<key>'))}
          </div>
        </div>
      </details>
    `,
  });
}

// ---- Media library --------------------------------------------------------

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

// Preview URL: with a public base the wsrv.nl proxy resizes on the fly
// (no local copies, no server work); otherwise a pre-generated variant or
// the original served through the app.
function mediaPreviewUrl(projectSlug: string, m: any, publicBase: string | null, width = 320): string {
  // Pinned rows preview from where they actually live.
  const url = m.url ?? mediaUrl(projectSlug, m.key, publicBase);
  if (url.startsWith('http')) return `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=${width}`;
  const key = m.variants?.thumb || m.key;
  return `/media/${projectSlug}/${key}`;
}

export function mediaPage({ user, projects, project, media, publicBase = null, variantsMode = '', hasSharp = false, directUpload = false, usage = {}, staleCount = 0, oldCopyCount = 0, storages = [], storageLabels = [], defaultStorage = 'local', pathPrefix = '', subfolders = [], notice: pageNotice, report, syncReport }: any): string {
  const base = `/admin/projects/${project.slug}`;
  const storageSelect = (name: string, title: string) => storages.length > 1
    ? `<select name="${name}" class="${SELECT_CLASS}" title="${escapeHtml(title)}">${storages
        .map((s: any) => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.label)}</option>`)
        .join('')}</select>`
    : '';
  const cards = media
    .map((m: any) => {
      const url = m.url ?? mediaUrl(project.slug, m.key, publicBase);
      const isImage = m.mime.startsWith('image/');
      const staleBadge = m.stale
        ? '<span class="inline-flex w-fit items-center bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground" title="Still served from the previous storage. Use Migrate media to move it.">old storage</span>'
        : '';
      const snippet = isImage ? `![${m.filename}](${url})` : `[${m.filename}](${url})`;
      const preview = isImage
        ? `<img src="${mediaPreviewUrl(project.slug, m, publicBase)}" alt="${escapeHtml(m.filename)}" loading="lazy" class="h-36 w-full object-cover bg-muted">`
        : `<div class="h-36 w-full bg-muted flex items-center justify-center text-xs font-medium uppercase tracking-wide text-muted-foreground">${escapeHtml(m.mime)}</div>`;
      const used = usage[m.key] || [];
      const usedBlock = used.length
        ? `<details class="relative" data-popover>
            <summary class="text-xs text-link cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden hover:underline">Used in ${used.length} ${used.length === 1 ? 'entry' : 'entries'}</summary>
            <div class="absolute left-0 top-full mt-1 z-10 w-64 border border-border bg-popover shadow-lg p-2 flex flex-col gap-1">
              ${used.map((u: any) => `<a class="text-xs text-link hover:underline truncate" href="${base}/collections/${u.collection}/${u.slug}">${escapeHtml(u.collectionName)}: ${u.slug.slice(0, 8)}…</a>`).join('')}
            </div>
          </details>`
        : '<span class="text-xs text-muted-foreground">Unused</span>';
      const storageBadge = m.storage && m.storage !== defaultStorage
        ? `<span class="inline-flex w-fit items-center bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground" title="Stored on ${escapeHtml(m.storage)}">${escapeHtml(m.storage)}</span>`
        : '';
      return `<div class="border border-border bg-card shadow-xs flex flex-col" data-media-item data-media-name="${escapeHtml(m.filename.toLowerCase())}" data-media-storage="${escapeHtml(m.storage || '')}">
        <a href="${url}" target="_blank" rel="noopener">${preview}</a>
        <div class="p-3 flex flex-col gap-2 text-sm">
          <span class="font-medium truncate" title="${escapeHtml(m.filename)}">${escapeHtml(m.filename)}</span>
          <span class="text-xs text-muted-foreground">${formatSize(m.size)}${m.width ? ` · ${m.width}×${m.height}` : ''}</span>
          ${staleBadge}${storageBadge}
          ${usedBlock}
          <div class="flex items-center gap-2">
            <button type="button" data-copy="${escapeHtml(snippet)}" class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} h-7 px-2.5 text-xs">Copy MD</button>
            <form method="post" action="${base}/media/${m.id}/delete" data-confirm="delete-media">
              ${button({ label: 'Delete', variant: 'ghost-destructive', small: true })}
            </form>
          </div>
        </div>
      </div>`;
    })
    .join('\n');

  const variantCheckbox = hasSharp && variantsMode !== 'off'
    ? checkbox({ name: 'variants', label: 'Generate resized variants (_320, _1024)', checked: variantsMode === 'on' })
    : '';

  const reportBlock = report ? preBlock(typeof report === 'string' ? report : JSON.stringify(report, null, 2)) : '';

  // Check-first sync report: what a sync would adopt (with previews for
  // images, by extension) and which rows lost their object. Adopting is the
  // explicit second step.
  let syncBlock = '';
  if (syncReport) {
    const thumb = (key: string) => {
      const isImage = /\.(jpe?g|png|gif|webp|avif|svg)$/i.test(key);
      if (!isImage || !syncReport.publicBase) return '';
      return `<img src="https://wsrv.nl/?url=${encodeURIComponent(`${syncReport.publicBase}/${key}`)}&w=48&h=48&fit=cover" alt="" loading="lazy" class="h-8 w-8 object-cover bg-muted">`;
    };
    const fileLink = (key: string) => syncReport.publicBase
      ? `<a class="text-link hover:underline break-all" href="${escapeHtml(`${syncReport.publicBase}/${key}`)}" target="_blank" rel="noopener">${escapeHtml(key)}</a>`
      : `<span class="break-all">${escapeHtml(key)}</span>`;
    const adoptableRows = (syncReport.adoptable || [])
      .map((o: any) => `<li class="flex items-center gap-2 text-sm">${thumb(o.key)}${fileLink(o.key)}<span class="text-xs text-muted-foreground ml-auto whitespace-nowrap">${formatSize(o.size)}</span></li>`)
      .join('');
    const missingRows = (syncReport.missing || [])
      .map((k: string) => `<li class="text-sm text-destructive break-all">${escapeHtml(k)}</li>`)
      .join('');
    syncBlock = `<div class="${CARD_CLASS}">
      <span class="text-sm font-medium">Sync check: ${escapeHtml(syncReport.storage)} (${syncReport.total} objects)</span>
      ${adoptableRows
        ? `<span class="text-xs text-muted-foreground">${syncReport.apply ? 'Adopted' : 'Not in the media library yet'} (${(syncReport.adoptable || []).length}):</span>
          <ul class="list-none p-0 m-0 flex flex-col gap-1.5 max-h-80 overflow-y-auto">${adoptableRows}</ul>`
        : '<p class="text-sm text-muted-foreground m-0">Every file in the storage is already in the media library.</p>'}
      ${missingRows ? `<span class="text-xs text-muted-foreground">Rows whose file is gone from the storage (${syncReport.missing.length}):</span><ul class="list-none p-0 m-0 flex flex-col gap-1">${missingRows}</ul>` : ''}
      ${!syncReport.apply && adoptableRows
        ? `<form method="post" action="${base}/media/sync" class="flex items-center gap-2">
            <input type="hidden" name="storage" value="${escapeHtml(syncReport.storage)}">
            <input type="hidden" name="apply" value="1">
            ${button({ label: `Adopt ${(syncReport.adoptable || []).length} file${(syncReport.adoptable || []).length === 1 ? '' : 's'}` })}
          </form>`
        : ''}
    </div>`;
  }

  // Path drill-down over nested keys adopted from S3: folders come from the
  // key paths themselves, nothing is stored.
  const crumbs = pathPrefix ? pathPrefix.split('/') : [];
  const breadcrumb = crumbs.length
    ? `<nav class="flex items-center gap-1 text-sm flex-wrap">
        <a class="text-link hover:underline" href="${base}/media">All media</a>
        ${crumbs.map((seg: string, i: number) => {
          const target = crumbs.slice(0, i + 1).join('/');
          const last = i === crumbs.length - 1;
          return `<span class="text-muted-foreground">/</span>${last
            ? `<span class="font-medium">${escapeHtml(seg)}</span>`
            : `<a class="text-link hover:underline" href="${base}/media?path=${encodeURIComponent(target)}">${escapeHtml(seg)}</a>`}`;
        }).join('')}
      </nav>`
    : '';
  const folderCards = subfolders.length
    ? `<div class="grid gap-2 @lg:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-6">${subfolders
        .map((f: any) => {
          const target = pathPrefix ? `${pathPrefix}/${f.name}` : f.name;
          return `<a href="${base}/media?path=${encodeURIComponent(target)}" class="border border-border bg-card shadow-xs p-3 flex items-center gap-2 text-sm hover:border-primary">
            <span class="shrink-0 text-xl text-muted-foreground">${ICONS.folder}</span>
            <span class="truncate font-medium">${escapeHtml(f.name)}</span>
            <span class="text-xs text-muted-foreground ml-auto">${f.count}</span>
          </a>`;
        })
        .join('')}</div>`
    : '';

  // Rows still on a previous storage: their links keep working, and this
  // banner offers the safe move (copy, rewrite entry URLs, never delete).
  const migrateBanner = staleCount
    ? `<div class="border border-border bg-card shadow-xs p-4 flex flex-wrap items-center gap-3">
        <p class="text-sm m-0 flex-1 min-w-64">${staleCount} file${staleCount === 1 ? ' is' : 's are'} still served from a previous storage. Links keep working. Migrating copies them to the current storage and updates every entry. The old copies stay until you delete them.</p>
        <form method="post" action="${base}/media/migrate">${button({ label: 'Migrate media to current storage' })}</form>
      </div>`
    : '';

  // Migrated rows whose old copy is still on the previous storage: offer
  // the deliberate delete. Checks existence first, reports per file.
  const cleanupBanner = oldCopyCount
    ? `<div class="border border-border bg-card shadow-xs p-4 flex flex-wrap items-center gap-3">
        <p class="text-sm m-0 flex-1 min-w-64">${oldCopyCount} migrated file${oldCopyCount === 1 ? ' still has its' : 's still have their'} old cop${oldCopyCount === 1 ? 'y' : 'ies'} on the previous storage. Nothing uses them any more.</p>
        <form method="post" action="${base}/media/cleanup" data-confirm="cleanup-media">${button({ label: 'Delete old copies now', variant: 'outline' })}</form>
      </div>`
    : '';

  return layout({
    title: `Media · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Media', `<div class="flex items-center gap-2">
        ${popover({
          summary: 'Sync storage',
          variant: 'outline',
          children: `<form method="post" action="${base}/media/sync" class="flex flex-col gap-4">
            <p class="text-xs text-muted-foreground m-0">Finds files that are in the storage but not listed here. Nothing changes until you confirm.</p>
            ${storageSelect('storage', 'Which storage to check')}
            ${button({ label: 'Check storage', variant: 'outline' })}
          </form>`,
        })}
        ${popover({
          summary: '+ Upload',
          children: `<form method="post" action="${base}/media" enctype="multipart/form-data" class="flex flex-col gap-4"${directUpload ? ` data-direct-upload="${base}/media"` : ''}>
            <label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium text-foreground">File (50 MB max)</span>
              <input type="file" name="file" required class="${FILE_INPUT_CLASS}">
            </label>
            ${storages.length > 1 ? `<label class="flex flex-col gap-1.5 text-sm">
              <span class="font-medium text-foreground">Storage</span>
              ${storageSelect('storage', 'Where this file is stored')}
            </label>` : ''}
            ${variantCheckbox}
            ${directUpload ? '<p class="text-xs text-muted-foreground m-0">Uploads go straight from the browser to the bucket (presigned). The bucket needs a CORS rule allowing PUT from this origin.</p>' : ''}
            ${button({ label: 'Upload' })}
          </form>`,
        })}</div>`)}
      ${migrateBanner}
      ${cleanupBanner}
      ${reportBlock}
      ${syncBlock}
      ${breadcrumb}
      ${folderCards}
      ${media.length
        ? `<div class="flex items-center gap-2 max-w-md">
            <input type="search" placeholder="Search by name" data-media-search class="${INPUT_CLASS}">
            ${storageLabels.length > 1 ? `<select data-media-storage-filter class="${SELECT_CLASS} w-auto" title="Filter by storage">
              <option value="">All storages</option>
              ${storageLabels.map((s: string) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
            </select>` : ''}
          </div>
          <div class="grid gap-4 @xl:grid-cols-2 @3xl:grid-cols-3 @5xl:grid-cols-4">${cards}</div>`
        : subfolders.length
          ? ''
          : EMPTY('No media yet. Upload images and files to use them in entries.')}
    `,
  });
}

// ---- Transfer (export/import + schema-as-code) ----------------------------

export function transferPage({ user, projects, project, collections, fieldTypes, notice: pageNotice, report }: any): string {
  const base = `/admin/projects/${project.slug}`;
  const download = (name: string, text: string, href: string) => `<li><a href="${href}" download class="flex items-center gap-3 px-4 py-2.5 text-sm text-foreground no-underline hover:bg-muted/50"><span class="flex-1 min-w-0"><span class="block font-medium">${name}</span><span class="text-muted-foreground">${text}</span></span><span class="text-lg text-muted-foreground">${ICONS.download}</span></a></li>`;
  const reportBlock = report ? preBlock(JSON.stringify(report, null, 2)) : '';
  return layout({
    title: `Import and export · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Import and export')}
      ${settingsSection('Export', 'Downloads as JSON, drafts included.', `
        <ul class="list-none m-0 p-0 border border-border bg-card shadow-xs divide-y divide-border">
          ${download('Whole project', 'Fields and entries', `${base}/export.json`)}
          ${download('Fields only', 'Collections and their fields', `${base}/schema.json`)}
          ${collections.map((c: any) => download(escapeHtml(c.name), 'Entries', `${base}/collections/${c.slug}/export.json`)).join('')}
        </ul>`)}
      ${settingsSection('Import content', 'JSON or CSV with a header row. You see a test run before anything is saved.', `
        <form method="post" action="${base}/import" enctype="multipart/form-data" class="${CARD_CLASS}">
          <div class="grid gap-4 @4xl:grid-cols-2">
          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium text-foreground">File</span>
            <input type="file" name="file" required accept=".json,.csv,application/json,text/csv" class="${FILE_INPUT_CLASS}">
          </label>
          ${selectField({
            label: 'Into collection',
            name: 'collection',
            required: true,
            options: collections.map((c: any) => ({ value: c.slug, label: c.name })),
          })}
          </div>
          ${button({ label: 'Upload and map fields' })}
        </form>`)}
      ${settingsSection('Apply schema', 'Create or update collections and fields from JSON. Same format as the Fields only export.', `
        <form method="post" action="${base}/schema/apply" class="${CARD_CLASS}" data-confirm="schema-delete" data-confirm-if="delete_missing">
          <textarea name="schema" aria-label="Schema JSON" rows="8" required spellcheck="false" placeholder='{ "collections": [ { "name": "Posts", "slug": "posts", "fields": [ { "name": "title", "label": "Title", "type": "text" } ] } ] }' class="${TEXTAREA_CLASS} min-h-44 max-h-[60vh]"></textarea>
          <div class="text-destructive">${checkbox({ name: 'delete_missing', label: 'Delete collections that are not in this schema' })}</div>
          ${button({ label: 'Apply schema' })}
        </form>
        ${reportBlock}`)}
    `,
  });
}

export function importMappingPage({ user, projects, project, collection, importId, sourceFields, rowCount, fieldTypes, notice: pageNotice }: any): string {
  const base = `/admin/projects/${project.slug}`;
  const targetOptions = collection.fields
    .map((f: any) => `<option value="field:${f.name}">${escapeHtml(f.label)} (${f.type})</option>`)
    .join('');
  const createOptions = fieldTypes.map((t: string) => `<option value="create:${t}">New ${t} field</option>`).join('');
  const rows = sourceFields
    .map((s: string, i: number) => {
      // Auto-select an existing field whose name matches the source field.
      const match = collection.fields.find((f: any) => f.name === s || f.label === s);
      return `<tr class="border-b border-border">
        <td class="p-3 text-sm"><code>${escapeHtml(s)}</code><input type="hidden" name="src_${i}" value="${escapeHtml(s)}"></td>
        <td class="px-3 py-2">
          <select name="map_${i}" class="${SELECT_CLASS}">
            <option value="skip">Skip</option>
            ${match ? targetOptions.replace(`value="field:${match.name}"`, `value="field:${match.name}" selected`) : targetOptions}
            ${createOptions}
          </select>
        </td>
      </tr>`;
    })
    .join('');
  const uniqueOptions = collection.fields.map((f: any) => `<option value="${f.name}">${escapeHtml(f.label)}</option>`).join('');
  return layout({
    title: `Import mapping · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Map fields')}
      <p class="text-sm text-muted-foreground">${rowCount} rows into <strong>${escapeHtml(collection.name)}</strong>. Choose where each field goes. Nothing is saved yet.</p>
      <form method="post" action="${base}/import/${importId}/check" class="flex flex-col gap-5 max-w-2xl">
        <div class="border border-border bg-card overflow-x-auto">
          <table class="w-full border-collapse">
            ${tableHead([{ label: 'Source field' }, { label: 'Maps to' }])}
            <tbody>${rows}</tbody>
          </table>
        </div>
        <label class="flex flex-col gap-1.5 text-sm max-w-xs">
          <span class="font-medium text-foreground">Unique field (optional)</span>
          <select name="unique" class="${SELECT_CLASS}">
            <option value="">None, every row becomes a new entry</option>
            ${uniqueOptions}
          </select>
          <span class="text-xs text-muted-foreground">A row with the same value updates that entry instead of adding a copy.</span>
        </label>
        <div class="flex gap-2">${button({ label: 'Dry run' })}<a class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline} no-underline" href="${base}/transfer">Cancel</a></div>
      </form>
    `,
  });
}

export function importReportPage({ user, projects, project, collection, importId, report, form, notice: pageNotice }: any): string {
  const base = `/admin/projects/${project.slug}`;
  // Replay the confirmed mapping through hidden inputs so apply runs the
  // exact plan the user saw.
  const mappingInputs = Object.entries(form)
    .filter(([k]) => /^(src_|map_)\d+$/.test(k) || k === 'unique')
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join('');
  const failures = Object.entries(report.coercionFailures)
    .map(([f, n]) => `<li>${escapeHtml(f)}: ${n} value(s) do not fit the field type (kept raw)</li>`)
    .join('');
  return layout({
    title: `Import dry run · ${project.name}`,
    user,
    projects,
    project,
    notice: pageNotice,
    body: `
      ${pageHeader('Dry run report')}
      <div class="${CARD_CLASS} max-w-2xl">
        <ul class="list-none p-0 m-0 flex flex-col gap-1 text-sm">
          <li>${report.total} rows: <strong>${report.created} new</strong>, <strong>${report.updated} updated</strong></li>
          ${report.newFields.length ? `<li>New fields: ${report.newFields.map((f: any) => `${escapeHtml(f.label)} (${f.type})`).join(', ')}</li>` : ''}
          ${failures || '<li class="text-muted-foreground">All values fit their field types.</li>'}
        </ul>
        <span class="text-sm font-medium">Sample</span>
        ${preBlock(JSON.stringify(report.sample, null, 2))}
        <form method="post" action="${base}/import/${importId}/apply" class="flex gap-2">
          ${mappingInputs}
          ${button({ label: `Import ${report.total} rows` })}
          <a class="${BUTTON_BASE} ${BUTTON_VARIANTS.outline}" href="${base}/transfer">Cancel</a>
        </form>
      </div>
    `,
  });
}

export function errorPage({ status, message }: { status: number; message: string }): string {
  return layout({
    title: `Error ${status}`,
    bare: true,
    body: `<h1 class="text-2xl font-semibold">${status}</h1><p class="text-sm text-muted-foreground">${escapeHtml(message)}</p><p class="text-sm"><a class="text-link" href="/admin/projects">Back to the start page</a></p>`,
  });
}
