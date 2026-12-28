import http from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, rmSync, readdirSync } from 'node:fs';
import { gzipSync, createGzip } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './lib/config.ts';
import { openCoreDb, ProjectDbManager, recordSlowQuery, listSlowQueries } from './lib/db.ts';
import {
  userCount,
  getUserByEmail,
  getUserById,
  createUser,
  verifyUserPassword,
  setUserPassword,
  createSession,
  getSession,
  deleteSession,
  isValidSlug,
  listProjects,
  getProjectBySlug,
  createProject,
  renameProject,
  deleteProjectRow,
  setSetting,
  deleteSetting,
  listSettingKeys,
  getSettingValue,
  addCredential,
  listCredentials,
  credentialCount,
  getCredentialByCredId,
  updateCredentialCounter,
  deleteCredential,
} from './lib/store.ts';
import { verifyRegistration, verifyAssertion, b64url } from './lib/webauthn.ts';
import { readMultipart } from './lib/multipart.ts';
import { exportSchema, exportCollection, exportProject, applySchema, restoreProject, parseImportFile, applyImport } from './lib/transfer.ts';
import { localBackend, s3Backend } from './lib/storage.ts';
import { listMedia, getMedia, createMedia, deleteMedia, findServableMedia, registerMedia, syncMedia, mediaUsage, mediaKeyFor, mediaPrefixFrom, adoptableKey, guessMime, hasSharp } from './lib/media.ts';
import { signValue, verifySignedValue } from './lib/crypto.ts';
import { fetchLogo } from './lib/logo.ts';
import { createStats, summarize } from './lib/stats.ts';
import { Router, readBody, readFormBody, parseCookies, setCookie, clearCookie } from './lib/router.ts';
import { handleMcp, callTool, UnknownToolError, ToolScopeError, rateLimitOk, retryAfterSeconds, rateLimitHeaders, ToolError, DEFAULT_RATE_LIMIT, MCP_BODY_LIMIT } from './lib/mcp.ts';
import { createCounters } from './lib/counters.ts';
import { buildOpenApi } from './lib/openapi.ts';
import { fireWebhook, type WebhookEvent } from './lib/webhooks.ts';
import {
  FIELD_TYPES,
  describeFieldTypes,
  isCounterType,
  mapMaxKeys,
  contentVersion,
  bumpContentVersion,
  bulkRewriteRefs,
  listCollections,
  getCollection,
  createCollection,
  addCollectionField,
  updateCollectionField,
  removeCollectionField,
  restoreCollectionField,
  SchemaImpactError,
  fieldUsage,
  validateEntryData,
  reorderCollectionFields,
  deleteCollection,
  listEntries,
  countEntries,
  entryCounts,
  scheduledTimes,
  shiftScheduled,
  datedEntries,
  hasUnpublishedChanges,
  patternRows,
  entryLabel,
  getEntry,
  createEntry,
  updateEntry,
  renameEntry,
  setCollectionRevisions,
  publishEntry,
  unpublishEntry,
  deleteEntry,
  entryVersion,
  listTrash,
  isoUtc,
  nextGoLive,
  publishEvent,
  restoreEntry,
  takeLive,
  trashCount,
  listRevisions,
  revertToRevision,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  setApiKeyMcp,
  verifyApiKey,
  listPublished,
  apiEtag,
  collectionIdBySlug,
  countPublished,
  listQuery,
  includeFields,
  expandRelations,
  QueryError,
  getPublished,
  slugify,
  uniqueSlug,
  getMeta,
  setMeta,
} from './lib/content.ts';
import { ADMIN_CSP,
  setupPage,
  loginPage,
  resetPasswordPage,
  projectListPage,
  projectDetailPage,
  globalSettingsPage,
  collectionsPage,
  collectionPage,
  collectionFieldsPage,
  trashPage,
  dayKeyer,
  dayOf,
  entryEditorPage,
  apiKeysPage,
  mediaPage,
  transferPage,
  importMappingPage,
  importReportPage,
  accountPage,
  errorPage,
} from './lib/views.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = 'yn_session';

// Every collection with its counts and schedule, plus the next entries to go
// live across the project.
function contentOverview(db) {
  const counts = entryCounts(db);
  const collections = listCollections(db).map((c) => {
    const n = counts.get(c.id) ?? { draft: 0, published: 0, scheduled: 0, total: 0 };
    return { ...c, counts: n, scheduled: n.scheduled ? scheduledTimes(db, c.id) : [] };
  });
  const upcoming = collections
    .filter((c) => c.scheduled.length)
    .flatMap((c) => listEntries(db, c.id, { status: 'scheduled', limit: 5 }).map((e) => ({ slug: e.slug, label: entryLabel(e, c), published_at: e.published_at, collection: { slug: c.slug, name: c.name } })))
    .sort((a, b) => (a.published_at < b.published_at ? -1 : 1))
    .slice(0, 5);
  return { collections, upcoming };
}

// Home page: request numbers, plus what each project holds and publishes next.
export function homeOverview({ coreDb, projectDbs, stats }, tz) {
  const requests = summarize(stats, tz);
  const projects = listProjects(coreDb).map((p) => {
    const { collections, upcoming } = contentOverview(projectDbs.get(p.slug));
    const sum = (state) => collections.reduce((n, c) => n + c.counts[state], 0);
    return { ...p, collections: collections.length, published: sum('published'), scheduled: sum('scheduled'), drafts: sum('draft'), upcoming, times: collections.flatMap((c) => c.scheduled), requests: requests.projects.get(p.slug) ?? null };
  });
  const day = "FROM slow_queries WHERE created_at >= datetime('now', '-1 day')";
  return {
    requests,
    projects,
    server: { uptime: process.uptime(), memory: process.memoryUsage.rss(), slow: coreDb.prepare(`SELECT COUNT(*) AS n, MAX(duration_ms) AS max ${day}`).get() },
  };
}

export function createApp(configOverrides: { baseDir?: string; [key: string]: any } = {}) {
  const config = { ...loadConfig(configOverrides.baseDir ?? __dirname), ...configOverrides };
  if (!config.masterKey || config.masterKey.length < 32) {
    const suggested = randomBytes(32).toString('base64url');
    throw new Error(
      'SECRET_KEY missing or shorter than 32 characters. Boring CMS refuses to start without it.\n' +
        `Suggested key, paste this line into .env:\n\nSECRET_KEY=${suggested}\n\n` +
        'Changing it later makes existing encrypted settings unreadable. (MASTER_KEY is accepted as a legacy alias.)',
    );
  }
  const migrationsDir = path.join(__dirname, 'migrations');
  const coreDb = openCoreDb(config.dataDir, migrationsDir);
  const stats = createStats(coreDb);
  const counters = createCounters();
  const projectDbs = new ProjectDbManager(config.dataDir, {
    beforeClose: (slug) => { counters.flush(slug); counters.forget(slug); },
    migrationsDir: path.join(migrationsDir, 'project'),
    onSlowQuery: (dbName, sql, ms) => recordSlowQuery(coreDb, dbName, sql, ms),
  });

  if (config.forcePasswordReset) {
    coreDb.exec('UPDATE users SET must_reset_password = 1');
  }

  const router = new Router();
  const publicDir = path.join(__dirname, 'public');

  // RFC 9110 13.1.2: If-None-Match uses weak comparison. Proxies (Cloudflare,
  // nginx gzip) weaken our tags to W/"..." and clients echo that form back.
  const inmMatch = (h: string | undefined, etag: string) =>
    !!h && (h.trim() === '*' || h.split(',').some((t) => t.trim().replace(/^W\//, '') === etag));

  // `memo` lets a caller keep the gzipped body next to a cached response.
  function send(req, res, status, body, headers = {}, memo?: { gz?: Buffer }) {
    const ms = performance.now() - req._start;
    res.setHeader('Server-Timing', `total;dur=${ms.toFixed(2)}`);
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    // gzip text responses when the client accepts it. zlib is stdlib, so this
    // keeps the zero-dependency rule. Only text/json/js, only above ~1KB, and
    // never double-encode something already compressed (e.g. media buffers).
    const type = String(res.getHeader('Content-Type') || '');
    if (
      body &&
      !res.getHeader('Content-Encoding') &&
      /text\/|application\/(json|javascript)|\+json/.test(type) &&
      /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) &&
      Buffer.byteLength(body) >= 1024
    ) {
      const gz = memo?.gz ?? gzipSync(body);
      if (memo) memo.gz = gz;
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.writeHead(status);
      return res.end(gz);
    }
    res.writeHead(status);
    res.end(body);
  }

  const HTML_HEADERS = {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': ADMIN_CSP,
  };

  function html(req, res, status, body) {
    send(req, res, status, body, HTML_HEADERS);
  }

  function redirect(req, res, location) {
    send(req, res, 302, '', { Location: location });
  }

  function currentUser(req) {
    const cookies = parseCookies(req);
    const signed = cookies[SESSION_COOKIE];
    if (!signed) return null;
    const sessionId = verifySignedValue(config.masterKey, signed);
    if (!sessionId) return null;
    const session = getSession(coreDb, sessionId);
    if (!session) return null;
    return getUserById(coreDb, session.user_id);
  }

  function currentSessionId(req) {
    const signed = parseCookies(req)[SESSION_COOKIE];
    return signed ? verifySignedValue(config.masterKey, signed) : null;
  }

  // Origin/rpId per request; behind TRUST_PROXY=1 the forwarded proto
  // decides https, which also flips session cookies to Secure.
  function requestOrigin(req) {
    const proto = config.trustProxy && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const host = (config.trustProxy && req.headers['x-forwarded-host']) || req.headers.host || `localhost:${config.port}`;
    return { origin: `${proto}://${host}`, rpId: String(host).split(':')[0], secure: proto === 'https' };
  }

  function loginUser(req, res, userId) {
    const sessionId = createSession(coreDb, userId);
    setCookie(res, SESSION_COOKIE, signValue(config.masterKey, sessionId), {
      maxAgeSeconds: 30 * 24 * 60 * 60,
      secure: requestOrigin(req).secure,
    });
  }

  // Short-lived signed challenge cookie: stateless, survives no DB write.
  const CHALLENGE_COOKIE = 'yn_challenge';

  function issueChallenge(req, res) {
    const challenge = randomBytes(32).toString('base64url');
    setCookie(res, CHALLENGE_COOKIE, signValue(config.masterKey, `${challenge}.${Date.now()}`), {
      maxAgeSeconds: 300,
      secure: requestOrigin(req).secure,
    });
    return challenge;
  }

  function readChallenge(req, res) {
    const signed = parseCookies(req)[CHALLENGE_COOKIE];
    const value = signed ? verifySignedValue(config.masterKey, signed) : null;
    clearCookie(res, CHALLENGE_COOKIE);
    if (!value) return null;
    const [challenge, ts] = value.split('.');
    if (Date.now() - Number(ts) > 5 * 60 * 1000) return null;
    return challenge;
  }

  function googleSettings() {
    const clientId = getSettingValue(coreDb, config.masterKey, { scope: 'global', key: 'google_client_id' });
    const clientSecret = getSettingValue(coreDb, config.masterKey, { scope: 'global', key: 'google_client_secret' });
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  // Password login can be turned off once a passkey or Google works, killing
  // the brute-force surface. Self-healing: if both alternatives are gone the
  // "off" setting is ignored, and FORCE_PASSWORD_RESET always re-enables it,
  // so the admin can never be locked out.
  function passwordLoginEnabled() {
    if (config.forcePasswordReset) return true;
    const off = getSettingValue(coreDb, config.masterKey, { scope: 'global', key: 'password_login' }) === 'off';
    if (!off) return true;
    return !(credentialCount(coreDb) > 0 || googleSettings());
  }

  function loginPageProps(extra = {}) {
    return { passkeys: credentialCount(coreDb) > 0, google: !!googleSettings(), password: passwordLoginEnabled(), ...extra };
  }

  // ---- Auth / setup routes ----------------------------------------------

  // First-run claim guard: on a public address the first visitor would become
  // admin, and scanners find /setup fast. Anything but a direct local connection
  // must give the token printed in the server log.
  // ponytail: a proxy that sends no X-Forwarded-For with TRUST_PROXY=0 looks local.
  const setupToken = randomBytes(18).toString('base64url');
  const setupIsLocal = (req) =>
    !config.trustProxy && !req.headers['x-forwarded-for'] && /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '');
  const setupTokenOk = (given) => {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(setupToken);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  router.get('/setup', (req, res) => {
    if (userCount(coreDb) > 0) return redirect(req, res, '/login');
    html(req, res, 200, setupPage({ needsToken: !setupIsLocal(req) }));
  });

  router.post('/setup', async (req, res) => {
    if (userCount(coreDb) > 0) return redirect(req, res, '/login');
    const form = await readFormBody(req);
    const needsToken = !setupIsLocal(req);
    if (needsToken && !setupTokenOk(form.setup_token)) {
      return html(req, res, 403, setupPage({ needsToken, error: 'Wrong setup token. Find it in the server log.' }));
    }
    const email = (form.email || '').trim().toLowerCase();
    const password = form.password || '';
    const confirm = form.password_confirm || '';
    if (!email || password.length < 8) {
      return html(req, res, 400, setupPage({ needsToken, error: 'Enter an email and a password of at least 8 characters.' }));
    }
    if (password !== confirm) {
      return html(req, res, 400, setupPage({ needsToken, error: 'Passwords do not match.' }));
    }
    const user = await createUser(coreDb, { email, password });
    loginUser(req, res, user.id);
    redirect(req, res, '/admin/projects');
  });

  router.get('/login', (req, res) => {
    if (userCount(coreDb) === 0) return redirect(req, res, '/setup');
    if (currentUser(req)) return redirect(req, res, '/admin/projects');
    html(req, res, 200, loginPage(loginPageProps()));
  });

  router.post('/login', async (req, res) => {
    if (userCount(coreDb) === 0) return redirect(req, res, '/setup');
    if (!passwordLoginEnabled()) {
      return html(req, res, 403, loginPage(loginPageProps({ error: 'Password login is disabled. Use a passkey or Google.' })));
    }
    // Brute-force guard: per-IP bucket checked before the password hash so
    // attackers cannot hammer credentials at full speed.
    const ipKey = `login:${clientIp(req)}`;
    if (!rateLimitOk(ipKey, 10)) {
      return html(req, res, 429, loginPage(loginPageProps({ error: 'Too many attempts. Try again shortly.' })));
    }
    const form = await readFormBody(req);
    const email = (form.email || '').trim().toLowerCase();
    const password = form.password || '';
    const user = getUserByEmail(coreDb, email);
    const ok = user && (await verifyUserPassword(user, password));
    if (!ok) {
      return html(req, res, 401, loginPage(loginPageProps({ error: 'Incorrect email or password.' })));
    }
    loginUser(req, res, user.id);
    if (user.must_reset_password) return redirect(req, res, '/reset-password');
    redirect(req, res, '/admin/projects');
  });

  router.post('/logout', (req, res) => {
    const cookies = parseCookies(req);
    const signed = cookies[SESSION_COOKIE];
    const sessionId = signed ? verifySignedValue(config.masterKey, signed) : null;
    if (sessionId) deleteSession(coreDb, sessionId);
    clearCookie(res, SESSION_COOKIE);
    redirect(req, res, '/login');
  });

  router.get('/reset-password', (req, res) => {
    const user = currentUser(req);
    if (!user) return redirect(req, res, '/login');
    html(req, res, 200, resetPasswordPage());
  });

  router.post('/reset-password', async (req, res) => {
    const user = currentUser(req);
    if (!user) return redirect(req, res, '/login');
    const form = await readFormBody(req);
    const password = form.password || '';
    const confirm = form.password_confirm || '';
    if (password.length < 8) {
      return html(req, res, 400, resetPasswordPage({ error: 'Password must be at least 8 characters.' }));
    }
    if (password !== confirm) {
      return html(req, res, 400, resetPasswordPage({ error: 'Passwords do not match.' }));
    }
    await setUserPassword(coreDb, user.id, password, { mustResetPassword: false, keepSessionId: currentSessionId(req) });
    redirect(req, res, '/admin/projects');
  });

  // ---- WebAuthn (passkeys) ------------------------------------------------

  router.post('/webauthn/register/options', (req, res) => {
    const user = currentUser(req);
    if (!user) return json(req, res, 401, { error: 'unauthorized' });
    const { rpId } = requestOrigin(req);
    json(req, res, 200, {
      challenge: issueChallenge(req, res),
      rp: { id: rpId, name: 'Boring CMS' },
      user: { id: b64url(Buffer.from(String(user.id))), name: user.email, displayName: user.email },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      excludeCredentials: listCredentials(coreDb, user.id).map((c) => ({ type: 'public-key', id: c.credential_id })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
  });

  router.post('/webauthn/register', async (req, res) => {
    const user = currentUser(req);
    if (!user) return json(req, res, 401, { error: 'unauthorized' });
    const challenge = readChallenge(req, res);
    if (!challenge) return json(req, res, 400, { error: 'Challenge expired, try again.' });
    let body;
    try {
      body = JSON.parse(await readBody(req));
      const { origin, rpId } = requestOrigin(req);
      const cred = verifyRegistration(body, { challenge, origin, rpId });
      addCredential(coreDb, {
        userId: user.id,
        name: (body.name || '').trim() || 'Passkey',
        credentialId: cred.credentialId,
        publicKeyJwk: cred.publicKeyJwk,
        counter: cred.counter,
        transports: body.transports || [],
      });
    } catch (err) {
      return json(req, res, 400, { error: err.message });
    }
    json(req, res, 200, { ok: true });
  });

  router.post('/webauthn/login/options', (req, res) => {
    if (credentialCount(coreDb) === 0) return json(req, res, 400, { error: 'No passkeys registered.' });
    const { rpId } = requestOrigin(req);
    json(req, res, 200, {
      challenge: issueChallenge(req, res),
      rpId,
      allowCredentials: coreDb.prepare('SELECT credential_id FROM credentials').all()
        .map((c) => ({ type: 'public-key', id: c.credential_id })),
      userVerification: 'preferred',
    });
  });

  router.post('/webauthn/login', async (req, res) => {
    const challenge = readChallenge(req, res);
    if (!challenge) return json(req, res, 400, { error: 'Challenge expired, try again.' });
    try {
      const body = JSON.parse(await readBody(req));
      const cred = getCredentialByCredId(coreDb, body.id);
      if (!cred) return json(req, res, 400, { error: 'Unknown passkey.' });
      const { origin, rpId } = requestOrigin(req);
      const { counter } = verifyAssertion(body, {
        publicKeyJwk: JSON.parse(cred.public_key),
        challenge,
        origin,
        rpId,
        counter: cred.counter,
      });
      updateCredentialCounter(coreDb, cred.id, counter);
      loginUser(req, res, cred.user_id);
    } catch (err) {
      return json(req, res, 400, { error: err.message });
    }
    json(req, res, 200, { ok: true });
  });

  // ---- Google OAuth (code flow with PKCE, plain fetch) --------------------

  const OAUTH_COOKIE = 'yn_oauth';

  router.get('/auth/google', (req, res) => {
    const g = googleSettings();
    if (!g) return redirect(req, res, '/login');
    const { origin, secure } = requestOrigin(req);
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    setCookie(res, OAUTH_COOKIE, signValue(config.masterKey, `${verifier}.${state}`), { maxAgeSeconds: 600, secure });
    const params = new URLSearchParams({
      client_id: g.clientId,
      redirect_uri: `${origin}/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    redirect(req, res, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  router.get('/auth/google/callback', async (req, res) => {
    const g = googleSettings();
    const url = new URL(req.url, 'http://localhost');
    const stored = parseCookies(req)[OAUTH_COOKIE];
    clearCookie(res, OAUTH_COOKIE);
    const value = stored ? verifySignedValue(config.masterKey, stored) : null;
    const [verifier, state] = (value || '').split('.');
    const fail = (message) => html(req, res, 401, loginPage(loginPageProps({ error: message })));
    if (!g || !verifier || url.searchParams.get('state') !== state) return fail('Google sign-in failed, try again.');
    const code = url.searchParams.get('code');
    if (!code) return fail('Google sign-in was cancelled.');
    try {
      const { origin } = requestOrigin(req);
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: g.clientId,
          client_secret: g.clientSecret,
          redirect_uri: `${origin}/auth/google/callback`,
          grant_type: 'authorization_code',
          code_verifier: verifier,
        }),
      });
      const token: any = await tokenRes.json();
      if (!token.access_token) return fail('Google token exchange failed.');
      const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      const info: any = await infoRes.json();
      const email = (info.email || '').toLowerCase();
      const user = email ? getUserByEmail(coreDb, email) : null;
      if (!user) return fail(`${email || 'That Google account'} is not the admin account.`);
      loginUser(req, res, user.id);
      redirect(req, res, '/admin/projects');
    } catch {
      fail('Google sign-in failed, try again.');
    }
  });

  // ---- Admin routes (session-guarded) ------------------------------------

  function requireAdmin(handler) {
    return async (req, res, params) => {
      const user = currentUser(req);
      if (!user) return redirect(req, res, '/login');
      if (user.must_reset_password) return redirect(req, res, '/reset-password');
      return handler(req, res, params, user);
    };
  }

  // ---- Account (password + passkeys) --------------------------------------

  function accountProps(user, extra = {}) {
    return {
      user,
      projects: listProjects(coreDb),
      credentials: listCredentials(coreDb, user.id),
      google: !!googleSettings(),
      passwordLogin: passwordLoginEnabled(),
      ...extra,
    };
  }

  router.get('/account', requireAdmin((req, res, params, user) => {
    html(req, res, 200, accountPage(accountProps(user)));
  }));

  // Turn password login off (only while a passkey or Google works) or back on.
  router.post('/account/login-methods', requireAdmin(async (req, res, params, user) => {
    const form = await readFormBody(req);
    const off = form.password_login === 'off';
    if (off && !(credentialCount(coreDb) > 0 || googleSettings())) {
      return html(req, res, 400, accountPage(accountProps(user, { notice: { type: 'error', message: 'Add a passkey or configure Google first, or you would be locked out.' } })));
    }
    setSetting(coreDb, config.masterKey, { scope: 'global', key: 'password_login', value: off ? 'off' : 'on' });
    html(req, res, 200, accountPage(accountProps(user, { notice: { type: 'success', message: off ? 'Password login disabled. The login page now only offers passkeys and Google.' : 'Password login re-enabled.' } })));
  }));

  router.post('/account/password', requireAdmin(async (req, res, params, user) => {
    const form = await readFormBody(req);
    const render = (notice) => html(req, res, notice.type === 'error' ? 400 : 200, accountPage(accountProps(user, { notice })));
    if (!(await verifyUserPassword(user, form.current_password || ''))) {
      return render({ type: 'error', message: 'Current password is incorrect.' });
    }
    const password = form.password || '';
    if (password.length < 8) return render({ type: 'error', message: 'New password must be at least 8 characters.' });
    if (password !== form.password_confirm) return render({ type: 'error', message: 'Passwords do not match.' });
    await setUserPassword(coreDb, user.id, password, { keepSessionId: currentSessionId(req) });
    render({ type: 'success', message: 'Password changed.' });
  }));

  router.post('/account/passkeys/:credId/delete', requireAdmin((req, res, params, user) => {
    deleteCredential(coreDb, user.id, Number.parseInt(params.credId, 10));
    redirect(req, res, '/account');
  }));

  function homePage(req, user, notice?: any) {
    const tz = parseCookies(req).tz || 'UTC';
    const overview = homeOverview({ coreDb, projectDbs, stats }, tz);
    return projectListPage({ user, projects: overview.projects, overview, tz, notice });
  }

  router.get(
    '/admin/projects',
    requireAdmin((req, res, params, user) => {
      html(req, res, 200, homePage(req, user));
    }),
  );

  router.post(
    '/admin/projects',
    requireAdmin(async (req, res, params, user) => {
      const form = await readFormBody(req);
      const name = (form.name || '').trim();
      if (!name) {
        return html(
          req,
          res,
          400,
          homePage(req, user, { type: 'error', message: 'Enter a project name.' }),
        );
      }
      const slug = uniqueSlug(slugify(name), (s) => !!getProjectBySlug(coreDb, s));
      createProject(coreDb, { slug, name });
      const newDb = projectDbs.get(slug); // create the project DB file now
      setMeta(newDb, 'rate_limit_per_min', '0');
      setMeta(newDb, 'counter_ip_limit_per_min', '0');
      redirect(req, res, '/admin/projects');
    }),
  );

  function renderProjectDetail(req: any, res: any, project: any, user: any, extra: any = {}, status = 200) {
    addNav(project, projectDbs.get(project.slug));
    const settingKeys = listSettingKeys(coreDb, { scope: 'project', projectId: project.id })
      .filter((s: any) => !['webhook_url', 'webhook_secret'].includes(s.key));
    const globalSettingKeys = plainSettingKeys();
    const mediaStorage = getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'media_storage' }) || '';
    const currentWebhookUrl = getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_url' }) || '';
    const currentWebhookSecret = getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_secret' }) || '';
    const editKey = new URL(req.url, 'http://localhost').searchParams.get('edit') || '';
    return html(
      req,
      res,
      status,
      projectDetailPage({
        user,
        projects: listProjects(coreDb),
        project,
        settingKeys,
        globalSettingKeys,
        editKey,
        storages: listStorages(),
        mediaStorage,
        mediaFileCount: localMediaFiles(project.slug).files.length,
        webhookUrl: currentWebhookUrl,
        hasWebhookSecret: !!currentWebhookSecret,
        logoSource: coreDb.prepare('SELECT source FROM project_logos WHERE project_id = ?').get(project.id)?.source ?? '',
        ...extra,
      }),
    );
  }

  function saveProjectWebhook(req: any, res: any, project: any, form: any, user: any) {
    const webhookUrl = (form.webhook_url ?? '').trim();
    const webhookSecret = (form.webhook_secret ?? '').trim();

    if (webhookUrl) {
      try {
        const u = new URL(webhookUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          throw new Error('invalid protocol');
        }
      } catch {
        return renderProjectDetail(
          req,
          res,
          project,
          user,
          {
            webhookUrl,
            notice: { type: 'error', message: 'Webhook URL must be a valid http or https URL.' },
          },
          400,
        );
      }
      setSetting(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_url', value: webhookUrl });
    } else {
      deleteSetting(coreDb, { scope: 'project', projectId: project.id, key: 'webhook_url' });
    }

    if (webhookSecret) {
      setSetting(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_secret', value: webhookSecret });
    }

    redirect(req, res, `/admin/projects/${project.slug}`);
  }

  // Tells the webhook when a scheduled entry goes live. Only projects with a
  // webhook are looked at, and an idle database is opened only when due.
  const goLive = new Map<string, { gen: any; next: number }>();
  function goLiveTick() {
    for (const project of listProjects(coreDb)) {
      try {
        if (!getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_url' })) { goLive.delete(project.slug); continue; }
        const known = goLive.get(project.slug);
        const open = projectDbs.handles.get(project.slug);
        if (known && known.next > Date.now() && (!open || open.db.gen === known.gen)) continue;
        const db = projectDbs.get(project.slug);
        // Older than a day: the webhook was added later, or the server was off too long to matter.
        for (const e of takeLive(db)) if (Date.parse(isoUtc(e.published_at)) > Date.now() - 864e5) triggerWebhook(project, e.collection, e.slug, 'entry.publish');
        goLive.set(project.slug, { gen: db.gen, next: nextGoLive(db) });
      } catch (err: any) {
        console.error(`go-live check failed for ${project.slug}: ${err.message}`);
      }
    }
  }
  const goLiveTimer = setInterval(goLiveTick, 30_000);
  goLiveTimer.unref();

  function triggerWebhook(project: any, collectionSlug: string, entrySlug: string, event: WebhookEvent) {
    try {
      const url = getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_url' });
      if (!url) return;
      const secret = getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'webhook_secret' });
      fireWebhook(url, secret, {
        event,
        project: project.slug,
        collection: collectionSlug,
        slug: entrySlug,
        at: new Date().toISOString(),
      });
    } catch {
      // Never block or fail the request on webhook problems
    }
  }

  router.get(
    '/admin/projects/:slug',
    requireAdmin((req, res, params, user) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      renderProjectDetail(req, res, project, user);
    }),
  );

  // Pick which shared storage this project uploads to. 'local' (or blank)
  // means the project's own disk folder / legacy s3_* settings.
  router.post(
    '/admin/projects/:slug/storage',
    requireAdmin(async (req, res, params) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const form = await readFormBody(req);
      const choice = (form.storage || 'local').trim();
      // Pin unpinned rows to the base they live under right now, so their
      // URLs keep working after the switch. "Migrate media" moves them later.
      const oldBase = mediaConfigFor(project).publicBase || '';
      const db = projectDbs.get(project.slug);
      db.prepare('UPDATE media SET base_url = ? WHERE base_url IS NULL').run(oldBase);
      setSetting(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key: 'media_storage', value: choice });
      // Rows already on the new storage's base unpin again (no-op switches,
      // or switching back).
      const newBase = mediaConfigFor(project).publicBase || '';
      db.prepare('UPDATE media SET base_url = NULL WHERE base_url = ?').run(newBase);
      redirect(req, res, `/admin/projects/${project.slug}`);
    }),
  );

  router.get(
    '/admin/projects/:slug/logo',
    requireAdmin((req, res, params) => {
      const row = coreDb.prepare('SELECT mime, body FROM project_logos JOIN projects ON projects.id = project_id WHERE slug = ?').get(params.slug);
      if (!row) return html(req, res, 404, errorPage({ status: 404, message: 'Not found.' }));
      // Someone else's file: never let it run script or be read as a page.
      send(req, res, 200, Buffer.from(row.body), { 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" });
    }),
  );

  router.post(
    '/admin/projects/:slug/rename',
    requireAdmin(async (req, res, params, user) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const form = await readFormBody(req);
      const name = (form.name || '').trim();
      const logo = form.logo === undefined ? null : String(form.logo).trim();
      const saved = coreDb.prepare('SELECT source FROM project_logos WHERE project_id = ?').get(project.id)?.source ?? '';
      let icon = logo;
      if (logo && logo === saved) icon = null; // unchanged
      else if (/^https?:\/\//i.test(logo ?? '')) {
        try {
          const { mime, body } = await fetchLogo(logo!);
          coreDb.prepare('INSERT OR REPLACE INTO project_logos (project_id, source, mime, body) VALUES (?, ?, ?, ?)').run(project.id, logo, mime, body);
          icon = `/admin/projects/${project.slug}/logo?v=${createHash('sha256').update(body).digest('hex').slice(0, 8)}`;
        } catch (err: any) {
          const reason = err.name === 'TimeoutError' || err.message === 'fetch failed' ? 'The site did not answer.' : err.message;
          return renderProjectDetail(req, res, project, user, { logoSource: logo, notice: { type: 'error', message: `Logo not saved. ${reason}` } }, 400);
        }
      } else if (logo !== null) coreDb.prepare('DELETE FROM project_logos WHERE project_id = ?').run(project.id);
      if (name) renameProject(coreDb, project.slug, name, icon);
      redirect(req, res, `/admin/projects/${project.slug}`);
    }),
  );

  router.post(
    '/admin/projects/:slug/webhook',
    requireAdmin(async (req, res, params, user) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const form = await readFormBody(req);
      saveProjectWebhook(req, res, project, form, user);
    }),
  );

  router.post(
    '/admin/projects/:slug/settings',
    requireAdmin(async (req, res, params, user) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const form = await readFormBody(req);
      if (form.webhook_url !== undefined || form.webhook_secret !== undefined) {
        return saveProjectWebhook(req, res, project, form, user);
      }
      const key = (form.key || '').trim();
      const value = form.value || '';
      if (key && value) {
        setSetting(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key, value });
      }
      redirect(req, res, `/admin/projects/${project.slug}`);
    }),
  );

  router.post(
    '/admin/projects/:slug/settings/delete',
    requireAdmin(async (req, res, params) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const form = await readFormBody(req);
      const key = (form.key || '').trim();
      if (key) deleteSetting(coreDb, { scope: 'project', projectId: project.id, key });
      redirect(req, res, `/admin/projects/${project.slug}`);
    }),
  );

  // Local media files owned by one project: plain filenames in
  // data/media/<slug>. Only this directory is ever touched.
  function localMediaFiles(slug) {
    const dir = path.join(config.dataDir, 'media', slug);
    if (!existsSync(dir)) return { dir, files: [] };
    const files = readdirSync(dir).filter((f) => {
      try {
        return statSync(path.join(dir, f)).isFile();
      } catch {
        return false;
      }
    });
    return { dir, files };
  }

  // True when any *other* project references this key in entry data (draft
  // or published). Plain LIKE scan, same house style as mediaUsage: no
  // stored relationships, so cross-project hotlinks are caught too.
  // Returns the using project's slug, or null.
  function mediaKeyUsedElsewhere(key, excludeSlug) {
    const esc = `%${key.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    for (const p of listProjects(coreDb)) {
      if (p.slug === excludeSlug) continue;
      if (!existsSync(projectDbs.dbPath(p.slug))) continue;
      const odb = projectDbs.get(p.slug);
      const hit = odb.prepare(
        "SELECT 1 FROM entries WHERE data LIKE ? ESCAPE '\\' OR published_data LIKE ? ESCAPE '\\' LIMIT 1",
      ).get(esc, esc);
      if (hit) return p.slug;
    }
    return null;
  }

  router.post(
    '/admin/projects/:slug/delete',
    requireAdmin(async (req, res, params, user) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const form = await readFormBody(req);
      if (form.confirm !== project.slug) {
        return renderProjectDetail(
          req,
          res,
          project,
          user,
          { notice: { type: 'error', message: 'Type the project slug exactly to confirm deletion.' } },
          400,
        );
      }
      // Local media is kept by default: files may be hotlinked from other
      // projects or wanted for reuse. Only with the explicit checkbox do we
      // remove this project's own files, and only those no other project
      // references anymore. Anything still used elsewhere stays on disk;
      // the keep list goes to the server console, not the redirect.
      if (form.delete_media === '1') {
        const { dir, files } = localMediaFiles(project.slug);
        let deleted = 0;
        const kept = [];
        for (const f of files) {
          const usedBy = mediaKeyUsedElsewhere(f, project.slug);
          if (usedBy) {
            kept.push(`${f} (still used by ${usedBy})`);
            continue;
          }
          try {
            unlinkSync(path.join(dir, f));
            deleted++;
          } catch {
            kept.push(`${f} (unreadable)`);
          }
        }
        if (kept.length === 0) {
          try {
            rmSync(dir, { recursive: true, force: true });
          } catch {
            // keeping leftovers is always safe
          }
        } else {
          console.error(`project delete ${project.slug}: kept ${kept.length} media file(s) still referenced elsewhere: ${kept.join(', ')}; deleted ${deleted}`);
        }
      }
      counters.flush(project.slug);
      counters.forget(project.slug);
      projectDbs.destroy(project.slug);
      deleteProjectRow(coreDb, project.slug);
      stats.forget(project.slug);
      redirect(req, res, '/admin/projects');
    }),
  );

  router.get(
    '/admin/settings',
    requireAdmin((req, res, params, user) => {
      const url = new URL(req.url, 'http://localhost');
      const editKey = url.searchParams.get('edit') || '';
      const storageEditName = url.searchParams.get('storage') || '';
      const storageEdit = storageEditName ? storageDetail(storageEditName) : null;
      html(req, res, 200, globalSettingsPage({ user, projects: listProjects(coreDb), settingKeys: plainSettingKeys(), editKey, storages: listStorageDetails(), storageEdit, slowQueries: listSlowQueries(coreDb) }));
    }),
  );

  // Storage blobs live in the settings table but get their own UI; keep
  // them out of the generic write-only secrets list.
  function plainSettingKeys() {
    return listSettingKeys(coreDb, { scope: 'global' }).filter((s) => !s.key.startsWith('storage_'));
  }

  // Everything except the secret, for display and edit pre-fill.
  function storageDetail(name) {
    const blob = getStorage(name);
    if (!blob) return null;
    const { secret, ...rest } = blob;
    return { name, ...rest };
  }

  function listStorageDetails() {
    return listStorages().map(storageDetail).filter(Boolean);
  }

  router.post(
    '/admin/settings',
    requireAdmin(async (req, res, params, user) => {
      const form = await readFormBody(req);
      const key = (form.key || '').trim();
      const value = form.value || '';
      if (key && value) {
        setSetting(coreDb, config.masterKey, { scope: 'global', key, value });
      }
      redirect(req, res, '/admin/settings');
    }),
  );

  router.post(
    '/admin/settings/delete',
    requireAdmin(async (req, res, params) => {
      const form = await readFormBody(req);
      const key = (form.key || '').trim();
      if (key) deleteSetting(coreDb, { scope: 'global', key });
      redirect(req, res, '/admin/settings');
    }),
  );

  // Add or update a shared storage. Stored as one encrypted global setting
  // storage_<name>; the edit form pre-fills everything except the secret,
  // and a blank secret on update keeps the existing one (re-roll by pasting
  // a new value only).
  router.post(
    '/admin/settings/storage',
    requireAdmin(async (req, res, params, user) => {
      const form = await readFormBody(req);
      const name = slugify((form.name || '').trim());
      const render = (notice) =>
        html(req, res, notice.type === 'error' ? 400 : 200, globalSettingsPage({ user, projects: listProjects(coreDb), settingKeys: plainSettingKeys(), storages: listStorageDetails(), notice }));
      const existing = name ? getStorage(name) : null;
      const secret = form.secret || existing?.secret || '';
      if (!name || !form.endpoint || !form.bucket || !form.key || !secret) {
        return render({ type: 'error', message: 'Name, endpoint, bucket, access key and secret are required.' });
      }
      const blob = {
        endpoint: form.endpoint.trim(),
        bucket: form.bucket.trim(),
        key: form.key.trim(),
        secret,
        region: (form.region || '').trim() || 'auto',
        public_url: (form.public_url || '').trim(),
      };
      // Test before saving: a probe PUT + LIST + DELETE proves the
      // credentials, bucket and endpoint actually work with the exact
      // permissions the CMS needs.
      if (form.skip_test !== '1') {
        const err = await probeStorage(blob);
        if (err) return render({ type: 'error', message: `Storage test failed, nothing saved: ${err}` });
      }
      setSetting(coreDb, config.masterKey, { scope: 'global', key: `storage_${name}`, value: JSON.stringify(blob) });
      render({ type: 'success', message: `Storage "${name}" ${form.skip_test === '1' ? 'saved without testing' : 'tested and saved'}. Select it on any project page.` });
    }),
  );

  router.post(
    '/admin/settings/storage/delete',
    requireAdmin(async (req, res) => {
      const form = await readFormBody(req);
      const name = slugify((form.name || '').trim());
      if (name) deleteSetting(coreDb, { scope: 'global', key: `storage_${name}` });
      redirect(req, res, '/admin/settings');
    }),
  );

  // ---- Content (collections, entries, revisions) -------------------------

  // Menu collection list. A getter, so only rendered pages pay for it.
  function addNav(project, db) {
    Object.defineProperty(project, 'nav', { get: () => {
      const counts = entryCounts(db);
      return listCollections(db).map((c) => ({ slug: c.slug, name: c.name, total: counts.get(c.id)?.total ?? 0 }));
    } });
  }

  // Wraps requireAdmin and resolves the project + its DB from :slug.
  function withProject(handler) {
    return requireAdmin((req, res, params, user) => {
      const project = getProjectBySlug(coreDb, params.slug);
      if (!project) return html(req, res, 404, errorPage({ status: 404, message: 'Project not found.' }));
      const db = projectDbs.get(project.slug);
      addNav(project, db);
      // Browser timezone (set by admin.js), so calendar days match the reader's.
      const ctx = { user, projects: listProjects(coreDb), project, tz: parseCookies(req).tz || 'UTC' };
      return handler(req, res, params, ctx, db);
    });
  }

  function collectFieldValues(collection, form) {
    const data = {};
    for (const f of collection.fields) {
      const raw = form[`field_${f.name}`];
      if (isCounterType(f.type)) continue; // server-managed, not entry data
      else if (f.type === 'boolean') data[f.name] = raw === '1';
      else if (f.type === 'number') data[f.name] = raw === '' || raw === undefined ? null : Number(raw);
      else if (f.type === 'json') {
        // Store parsed JSON when valid so the API serves real structures;
        // keep the raw string otherwise instead of losing the input.
        try { data[f.name] = raw ? JSON.parse(raw) : null; } catch { data[f.name] = raw; }
      }
      else if (f.type === 'relation') {
        const slugs = Array.isArray(raw) ? raw : raw ? [raw] : [];
        data[f.name] = f.multiple ? slugs : (slugs[0] ?? '');
      }
      else data[f.name] = raw ?? '';
    }
    return data;
  }

  router.get('/admin/projects/:slug/collections', withProject((req, res, params, ctx, db) => {
    html(req, res, 200, collectionsPage({ ...ctx, ...contentOverview(db) }));
  }));

  router.post('/admin/projects/:slug/collections', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const name = (form.name || '').trim();
    if (!name) {
      return html(req, res, 400, collectionsPage({ ...ctx, ...contentOverview(db), notice: { type: 'error', message: 'Enter a collection name.' } }));
    }
    const collection = createCollection(db, name);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${collection.slug}`);
  }));

  // ---- Media --------------------------------------------------------------

  // Storage registry: global settings named storage_<name> hold a JSON blob
  // (endpoint, bucket, key, secret, region, public_url). Configure once,
  // any project can select one via its media_storage setting.
  function listStorages() {
    return listSettingKeys(coreDb, { scope: 'global' })
      .map((s) => s.key)
      .filter((k) => k.startsWith('storage_'))
      .map((k) => k.slice('storage_'.length));
  }

  // Write, list and delete a probe object: the three permissions the CMS
  // needs. Returns an error string, or null when the storage works.
  async function probeStorage(blob) {
    const backend = s3Backend({
      endpoint: blob.endpoint,
      bucket: blob.bucket,
      region: blob.region || 'auto',
      accessKey: blob.key,
      secretKey: blob.secret,
    });
    const probeKey = `boring-cms-probe-${randomBytes(4).toString('hex')}.txt`;
    try {
      await backend.put(probeKey, Buffer.from('Boring CMS storage probe'), 'text/plain');
      await backend.list();
      await backend.remove(probeKey);
      return null;
    } catch (err) {
      return String(err.message || err).slice(0, 300);
    }
  }

  function getStorage(name) {
    const raw = getSettingValue(coreDb, config.masterKey, { scope: 'global', key: `storage_${name}` });
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  function sharedStorageConfig(shared) {
    const publicUrl = (shared.public_url || '').replace(/\/+$/, '') || null;
    return {
      backend: s3Backend({
        endpoint: shared.endpoint,
        bucket: shared.bucket,
        region: shared.region || 'auto',
        accessKey: shared.key,
        secretKey: shared.secret,
        publicUrl,
      }),
      publicBase: publicUrl,
      isS3: true,
    };
  }

  function localStorageConfig(project) {
    return { backend: localBackend(path.join(config.dataDir, 'media', project.slug)), publicBase: null, isS3: false };
  }

  // The project's default upload storage: a shared global storage if
  // selected, else the legacy per-project s3_* settings, else local disk.
  function mediaConfigFor(project) {
    const setting = (key) =>
      getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key });
    const storageName = setting('media_storage');
    const shared = storageName && storageName !== 'local' ? getStorage(storageName) : null;
    if (shared) return sharedStorageConfig(shared);
    if (setting('media_backend') === 's3') {
      return sharedStorageConfig({
        endpoint: setting('s3_endpoint'),
        bucket: setting('s3_bucket'),
        region: setting('s3_region'),
        key: setting('s3_key'),
        secret: setting('s3_secret'),
        public_url: setting('s3_public_url'),
      });
    }
    return localStorageConfig(project);
  }

  function mediaBackendFor(project) {
    return mediaConfigFor(project).backend;
  }

  // Name of the project's default storage as shown in storage pickers.
  function defaultStorageName(project) {
    const setting = (key) =>
      getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: project.id, key });
    const name = setting('media_storage');
    if (name && name !== 'local' && getStorage(name)) return name;
    if (!name && setting('media_backend') === 's3') return 'legacy-s3';
    return 'local';
  }

  // Resolve an explicit storage choice from a form. '' or the default name
  // means "use the project default". Any storage stays usable at any time;
  // the project setting only picks the default.
  function storageChoiceConfig(project, choice) {
    const def = defaultStorageName(project);
    if (!choice || choice === def) return { name: def, isDefault: true, ...mediaConfigFor(project) };
    if (choice === 'local') return { name: 'local', isDefault: false, ...localStorageConfig(project) };
    const shared = getStorage(choice);
    if (!shared) return { name: def, isDefault: true, ...mediaConfigFor(project) };
    return { name: choice, isDefault: false, ...sharedStorageConfig(shared) };
  }

  // Rows uploaded to a non-default storage get pinned to where they live, so
  // switching the default never breaks their URLs.
  function pinBaseFor(chosen) {
    return chosen.isDefault ? null : chosen.publicBase || '';
  }

  // Old base -> a backend with object rights there: local disk, or the
  // shared storage whose public URL matches.
  function backendForBase(project, base) {
    if (base === '') return localBackend(path.join(config.dataDir, 'media', project.slug));
    for (const name of listStorages()) {
      const s = getStorage(name);
      if (s && (s.public_url || '').replace(/\/+$/, '') === base) {
        return s3Backend({ endpoint: s.endpoint, bucket: s.bucket, region: s.region || 'auto', accessKey: s.key, secretKey: s.secret });
      }
    }
    return null;
  }

  // Storage options offered in upload/sync/filter selects: the default, local
  // disk, and every shared storage with a public URL (without one, a
  // non-default storage could not serve its files).
  function storageOptions(project) {
    const def = defaultStorageName(project);
    const options = [{ name: def, label: `${def} (default)` }];
    if (def !== 'local') options.push({ name: 'local', label: 'local' });
    for (const name of listStorages()) {
      if (name === def) continue;
      const s = getStorage(name);
      if (s && (s.public_url || '').trim()) options.push({ name, label: name });
    }
    return options;
  }

  // Effective URL per row: pinned rows (base_url set on a storage switch)
  // keep serving from where the file actually lives; unpinned rows follow
  // the project's current storage. stale = pinned somewhere else.
  function mediaUrlFor(m, project, publicBase) {
    const base = m.base_url === null || m.base_url === undefined ? publicBase || '' : m.base_url;
    return (key) => (base ? `${base}/${key}` : `/media/${project.slug}/${key}`);
  }

  function decorateMedia(m, project, publicBase) {
    const urlFor = mediaUrlFor(m, project, publicBase);
    const stale = m.base_url !== null && m.base_url !== undefined && m.base_url !== (publicBase || '');
    return { ...m, url: urlFor(m.key), stale };
  }

  // Key-authenticated upload shared by the REST media route and the MCP
  // upload_media tool. Throws ToolError with a client-safe message on bad
  // input; returns {id, key, url} with the full public URL.
  async function apiUploadMedia(project, db, { filename, mime = '', data, path: rawPath = '', storage = '', variants = false }) {
    const prefix = mediaPrefixFrom(String(rawPath).replace(/^\/+|\/+$/g, ''));
    if (prefix === null) throw new ToolError('Invalid path: use "/"-separated segments of letters, digits, ".", "_", "-" (no dot-only segments).');
    const chosen = storageChoiceConfig(project, String(storage).trim());
    if (prefix && !chosen.publicBase) throw new ToolError('Folder paths need a storage with a public base URL; the chosen storage has none.');
    const media = await createMedia(db, chosen.backend, { filename, mime: mime || guessMime(filename), data }, { withVariants: !!variants, prefix });
    const pin = pinBaseFor(chosen);
    if (pin !== null) db.prepare('UPDATE media SET base_url = ? WHERE id = ? AND base_url IS NULL').run(pin, media.id);
    const base = pin === null ? chosen.publicBase : pin || null;
    return { id: media.id, key: media.key, url: base ? `${base}/${media.key}` : `/media/${project.slug}/${media.key}` };
  }

  // Storage label per row for the gallery filter: where the file lives.
  function storageLabelFor(m, defaultName, baseNames) {
    if (m.base_url === null || m.base_url === undefined) return defaultName;
    if (m.base_url === '') return 'local';
    return baseNames[m.base_url] || 'other';
  }

  function mediaCtx(ctx, db, pathPrefix = '') {
    const setting = (key) => getSettingValue(coreDb, config.masterKey, { scope: 'project', projectId: ctx.project.id, key });
    const { publicBase, isS3 } = mediaConfigFor(ctx.project);
    const defaultName = defaultStorageName(ctx.project);
    const baseNames = {};
    for (const name of listStorages()) {
      const s = getStorage(name);
      const base = (s?.public_url || '').replace(/\/+$/, '');
      if (base) baseNames[base] = name;
    }
    const all = listMedia(db).map((m) => ({
      ...decorateMedia(m, ctx.project, publicBase),
      storage: storageLabelFor(m, defaultName, baseNames),
    }));
    // Path drill-down: nested keys (adopted from S3) browse like folders.
    const prefix = pathPrefix ? `${pathPrefix}/` : '';
    const media = [];
    const subfolders = new Map();
    for (const m of all) {
      if (pathPrefix && !m.key.startsWith(prefix)) continue;
      const rest = m.key.slice(prefix.length);
      if (!pathPrefix && !m.key.includes('/')) media.push(m);
      else if (pathPrefix && !rest.includes('/')) media.push(m);
      else {
        const seg = (pathPrefix ? rest : m.key).split('/')[0];
        subfolders.set(seg, (subfolders.get(seg) || 0) + 1);
      }
    }
    // Per-image "where used": a plain scan, no stored relationships.
    const usage = Object.fromEntries(media.map((m) => [m.key, mediaUsage(db, m.key)]));
    return {
      ...ctx,
      media,
      usage,
      pathPrefix,
      subfolders: [...subfolders.entries()].sort().map(([name, count]) => ({ name, count })),
      staleCount: all.filter((m) => m.stale).length,
      oldCopyCount: all.filter((m) => m.migrated_from !== null && m.migrated_from !== undefined).length,
      storages: storageOptions(ctx.project),
      storageLabels: [...new Set(all.map((m) => m.storage))].sort(),
      defaultStorage: defaultName,
      publicBase,
      variantsMode: setting('media_variants') || '',
      hasSharp,
      directUpload: isS3,
    };
  }

  // Media + relation-field option lists for the entry editor.
  // relationOptions is { fieldName: [{slug, label}] }, capped at 500 per
  // target collection (ponytail: fine at current scale, add a searchable
  // picker if a target collection outgrows a plain <select>).
  function editorMedia(ctx, db) {
    const { publicBase } = mediaConfigFor(ctx.project);
    const relationOptions: Record<string, Array<{ slug: string; label: string }>> = {};
    for (const f of ctx.collection.fields) {
      if (f.type !== 'relation' || !f.collection) continue;
      const target = getCollection(db, f.collection);
      relationOptions[f.name] = target
        ? listEntries(db, target.id, { limit: 500 }).map((e) => ({ slug: e.slug, label: entryLabel(e, target) }))
        : [];
    }
    return { media: listMedia(db).map((m) => decorateMedia(m, ctx.project, publicBase)), publicBase, relationOptions };
  }

  router.get('/admin/projects/:slug/media', withProject((req, res, params, ctx, db) => {
    const raw = new URL(req.url, 'http://localhost').searchParams.get('path') || '';
    const pathPrefix = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(raw) ? raw : '';
    html(req, res, 200, mediaPage(mediaCtx(ctx, db, pathPrefix)));
  }));

  router.post('/admin/projects/:slug/media', withProject(async (req, res, params, ctx, db) => {
    let upload;
    try {
      upload = await readMultipart(req);
    } catch (err) {
      return html(req, res, 400, mediaPage({ ...mediaCtx(ctx, db), notice: { type: 'error', message: err.message } }));
    }
    const file = upload.files.file;
    const wantsJson = upload.fields.json === '1';
    if (!file) {
      if (wantsJson) return json(req, res, 400, { error: 'Choose a file to upload.' });
      return html(req, res, 400, mediaPage({ ...mediaCtx(ctx, db), notice: { type: 'error', message: 'Choose a file to upload.' } }));
    }
    const chosen = storageChoiceConfig(ctx.project, (upload.fields.storage || '').trim());
    const media = await createMedia(db, chosen.backend, file, {
      withVariants: upload.fields.variants === '1',
    });
    const pin = pinBaseFor(chosen);
    if (pin !== null) db.prepare('UPDATE media SET base_url = ? WHERE id = ? AND base_url IS NULL').run(pin, media.id);
    // json=1: the entry editor uploads from the image picker via fetch and
    // needs the public URL back instead of a redirect.
    if (wantsJson) {
      const base = pin === null ? chosen.publicBase : pin || null;
      return json(req, res, 200, { id: media.id, key: media.key, url: base ? `${base}/${media.key}` : `/media/${ctx.project.slug}/${media.key}` });
    }
    redirect(req, res, `/admin/projects/${ctx.project.slug}/media`);
  }));

  // Presigned browser-to-bucket upload: sign, let the browser PUT, then
  // register the row. Bytes never pass through the server.
  router.post('/admin/projects/:slug/media/presign', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const chosen = storageChoiceConfig(ctx.project, (form.storage || '').trim());
    if (!/^[0-9a-f]{64}$/.test(form.hash || '') || !form.filename) {
      return json(req, res, 400, { error: 'hash (sha256 hex) and filename required' });
    }
    const prefix = mediaPrefixFrom(String(form.path || '').replace(/^\/+|\/+$/g, ''));
    if (prefix === null) return json(req, res, 400, { error: 'invalid path' });
    if (prefix && !chosen.publicBase) return json(req, res, 400, { error: 'Folder paths need a storage with a public base URL.' });
    const { key } = mediaKeyFor(form.hash, form.filename, prefix);
    const url = chosen.backend.presignPut(key, form.mime || 'application/octet-stream');
    if (!url) return json(req, res, 400, { error: 'Direct upload needs the S3 backend.' });
    json(req, res, 200, { url, key });
  }));

  router.post('/admin/projects/:slug/media/register', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const chosenReg = storageChoiceConfig(ctx.project, (form.storage || '').trim());
    if (!adoptableKey(form.key || '', !!chosenReg.publicBase) || !form.filename) {
      return json(req, res, 400, { error: 'key and filename required' });
    }
    const media = registerMedia(db, {
      filename: form.filename,
      key: form.key,
      mime: form.mime || 'application/octet-stream',
      size: Number(form.size) || 0,
      width: Number(form.width) || null,
      height: Number(form.height) || null,
    });
    const pin = pinBaseFor(chosenReg);
    if (pin !== null) db.prepare('UPDATE media SET base_url = ? WHERE id = ? AND base_url IS NULL').run(pin, media.id);
    json(req, res, 200, { id: media.id, key: media.key });
  }));

  // Check-first sync: the default run only reports what would happen
  // (adoptable files with preview links, rows whose object is gone); apply=1
  // actually adopts. A storage select syncs any configured storage, with
  // adopted rows pinned to where they live.
  router.post('/admin/projects/:slug/media/sync', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const choice = (form.storage || '').trim();
    const chosen = storageChoiceConfig(ctx.project, choice);
    const apply = form.apply === '1';
    let report;
    try {
      report = await syncMedia(db, chosen.backend, { apply, allowNested: !!chosen.publicBase });
    } catch (err) {
      return html(req, res, 400, mediaPage({ ...mediaCtx(ctx, db), notice: { type: 'error', message: err.message } }));
    }
    const pin = pinBaseFor(chosen);
    if (apply && pin !== null) {
      for (const key of report.adopted) {
        db.prepare('UPDATE media SET base_url = ? WHERE key = ? AND base_url IS NULL').run(pin, key);
      }
    }
    const summary = apply
      ? `${report.adopted.length} adopted, ${report.missing.length} missing of ${report.total} objects.`
      : `${report.adoptable.length} adoptable, ${report.missing.length} missing of ${report.total} objects. Nothing changed yet.`;
    html(req, res, 200, mediaPage({
      ...mediaCtx(ctx, db),
      syncReport: { ...report, apply, storage: chosen.name, publicBase: chosen.publicBase },
      notice: { type: 'success', message: apply ? `Storage synced: ${summary}` : `Sync check (${chosen.name}): ${summary}` },
    }));
  }));

  router.post('/admin/projects/:slug/media/:id/delete', withProject(async (req, res, params, ctx, db) => {
    const m = getMedia(db, Number(params.id));
    // Pinned rows live on another storage; delete the object there, not on
    // the current default. Unknown base: remove the row, leave the object.
    const backend = m && m.base_url !== null && m.base_url !== undefined
      ? backendForBase(ctx.project, m.base_url)
      : mediaBackendFor(ctx.project);
    if (backend) await deleteMedia(db, backend, Number(params.id));
    else if (m) db.prepare('DELETE FROM media WHERE id = ?').run(m.id);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/media`);
  }));

  // Copy pinned rows to the current storage, then rewrite every entry URL
  // to the new base. Never overwrites an existing object in the destination
  // and never deletes from the source, so the old bucket stays intact until
  // the admin removes it themselves.
  router.post('/admin/projects/:slug/media/migrate', withProject(async (req, res, params, ctx, db) => {
    const { backend, publicBase } = mediaConfigFor(ctx.project);
    const stale = listMedia(db)
      .map((m) => decorateMedia(m, ctx.project, publicBase))
      .filter((m) => m.stale);
    const localDir = path.join(config.dataDir, 'media', ctx.project.slug);
    const lines = [];
    let moved = 0;
    let failed = 0;
    let rewrote = 0;

    async function readSource(m, key) {
      if (m.base_url === '') {
        const p = path.join(localDir, key);
        return existsSync(p) ? readFileSync(p) : null;
      }
      const res = await fetch(`${m.base_url}/${key}`);
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    }

    for (const m of stale) {
      const keys = [m.key, ...Object.values(m.variants)];
      try {
        for (const key of keys) {
          // No overwrite: if the destination already has the object, keep it.
          if (await backend.exists(key)) continue;
          const buf = await readSource(m, key);
          if (!buf) throw new Error(`source object missing: ${key}`);
          await backend.put(key, buf, m.mime);
        }
        const oldFor = mediaUrlFor(m, ctx.project, publicBase);
        const newFor = mediaUrlFor({ base_url: null }, ctx.project, publicBase);
        for (const key of keys) {
          const oldUrl = oldFor(key);
          const newUrl = newFor(key);
          if (oldUrl === newUrl) continue;
          const changed = db.prepare(
            "UPDATE entries SET data = replace(data, ?, ?), published_data = CASE WHEN published_data IS NULL THEN NULL ELSE replace(published_data, ?, ?) END WHERE data LIKE ? OR published_data LIKE ?",
          ).run(oldUrl, newUrl, oldUrl, newUrl, `%${oldUrl}%`, `%${oldUrl}%`);
          rewrote += changed.changes;
        }
        db.prepare('UPDATE media SET base_url = NULL, migrated_from = ? WHERE id = ?').run(m.base_url, m.id);
        moved += 1;
        lines.push(`moved ${m.key}`);
      } catch (err) {
        failed += 1;
        lines.push(`FAILED ${m.key}: ${String(err.message || err).slice(0, 200)}`);
      }
    }
    if (rewrote > 0) bumpContentVersion(db);
    const summary = `${moved} moved, ${failed} failed, ${rewrote} entry rewrites. Old copies were kept; delete them from the media page when ready.`;
    html(req, res, 200, mediaPage({
      ...mediaCtx(ctx, db),
      report: lines.join('\n'),
      notice: { type: failed ? 'error' : 'success', message: `Migration finished: ${summary}` },
    }));
  }));

  // Delete the old copies left behind by a migration, on demand. Checks
  // each object still exists first and reports what it found. Rows whose
  // old storage credentials are gone are skipped, retryable later.
  router.post('/admin/projects/:slug/media/cleanup', withProject(async (req, res, params, ctx, db) => {
    const rows = listMedia(db).filter((m) => m.migrated_from !== null && m.migrated_from !== undefined);
    const localDir = path.join(config.dataDir, 'media', ctx.project.slug);
    const lines = [];
    let deleted = 0;
    let gone = 0;
    let skipped = 0;

    async function existsAt(base, key) {
      if (base === '') return existsSync(path.join(localDir, key));
      try {
        return (await fetch(`${base}/${key}`, { method: 'HEAD' })).ok;
      } catch {
        return false;
      }
    }

    const currentBase = mediaConfigFor(ctx.project).publicBase || '';
    for (const m of rows) {
      // Never delete the copy the row currently serves from (e.g. after
      // switching back to the old storage).
      const servingBase = m.base_url === null || m.base_url === undefined ? currentBase : m.base_url;
      if (servingBase === m.migrated_from) {
        skipped += 1;
        lines.push(`SKIPPED ${m.key}: the old copy is the one currently in use`);
        continue;
      }
      const backend = backendForBase(ctx.project, m.migrated_from);
      if (!backend) {
        skipped += 1;
        lines.push(`SKIPPED ${m.key}: no storage configured for ${m.migrated_from}, cannot delete there`);
        continue;
      }
      const keys = [m.key, ...Object.values(m.variants)];
      try {
        for (const key of keys) {
          if (await existsAt(m.migrated_from, key)) {
            await backend.remove(key);
            deleted += 1;
            lines.push(`deleted ${key} from ${m.migrated_from || 'local disk'}`);
          } else {
            gone += 1;
            lines.push(`already gone: ${key}`);
          }
        }
        db.prepare('UPDATE media SET migrated_from = NULL WHERE id = ?').run(m.id);
      } catch (err) {
        skipped += 1;
        lines.push(`FAILED ${m.key}: ${String(err.message || err).slice(0, 200)}`);
      }
    }
    const summary = `${deleted} deleted, ${gone} already gone, ${skipped} skipped.`;
    html(req, res, 200, mediaPage({
      ...mediaCtx(ctx, db),
      report: lines.join('\n'),
      notice: { type: skipped ? 'error' : 'success', message: `Old copy cleanup: ${summary}` },
    }));
  }));

  // Public serve route. Keys are content-hashed, so responses are immutable.
  router.get('/media/:slug/:key', async (req, res, params) => {
    const project = getProjectBySlug(coreDb, params.slug);
    if (!project || !/^[A-Za-z0-9._-]+$/.test(params.key)) {
      return send(req, res, 404, 'Not found');
    }
    const db = projectDbs.get(project.slug);
    const found = findServableMedia(db, params.key);
    if (!found) return send(req, res, 404, 'Not found');
    // Pinned rows serve from where the file actually lives, not from the
    // project's current storage (which may not have the object yet).
    if (found.media.base_url) return redirect(req, res, `${found.media.base_url}/${params.key}`);
    const backend = found.media.base_url === ''
      ? localBackend(path.join(config.dataDir, 'media', project.slug))
      : mediaBackendFor(project);
    const publicUrl = backend.publicUrl(params.key);
    if (publicUrl) return redirect(req, res, publicUrl);
    const stream = await backend.stream(params.key);
    if (!stream) return send(req, res, 404, 'Not found');
    // Uploads share an origin with the admin session, so a key with upload scope
    // must not be able to plant a page or script. Passive types render, the rest
    // download, SVG renders with scripts off.
    const mime = found.media.mime;
    const passive = /^(image\/|video\/|audio\/|font\/|text\/plain|application\/pdf)/.test(mime);
    const headers: Record<string, string> = {
      'Content-Type': passive ? mime : 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    };
    if (!passive) headers['Content-Disposition'] = 'attachment';
    if (/svg/i.test(mime)) headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
    res.writeHead(200, headers);
    stream.pipe(res);
  });

  // Resolves the collection too.
  function withCollection(handler) {
    return withProject((req, res, params, ctx, db) => {
      const collection = getCollection(db, params.cslug);
      if (!collection) return html(req, res, 404, errorPage({ status: 404, message: 'Collection not found.' }));
      return handler(req, res, params, { ...ctx, collection }, db);
    });
  }

  // Form value -> UTC date string, '' for empty (now), null when invalid.
  // admin.js has already converted the typed local time to UTC.
  function parsePublishAt(value): string | null {
    const at = String(value || '').trim().replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d)$/, '$1:00Z');
    if (at && (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?(\.\d+)?Z?$/.test(at) || Number.isNaN(new Date(at).getTime()))) return null;
    return at;
  }

  function listView(ctx, db, { q = '', status = '', day = '', month = '', patterns = false, by = '', page = 1, notice = undefined }: any) {
    const limit = 50;
    const counts = entryCounts(db).get(ctx.collection.id) ?? { draft: 0, published: 0, scheduled: 0, total: 0 };
    const scheduled = counts.scheduled ? scheduledTimes(db, ctx.collection.id) : [];
    const view = { ...ctx, counts, scheduled, notice };
    // One calendar day: the go-live times that fall on it in the reader's
    // timezone, plus the drafts that could be scheduled there.
    if (day) {
      const key = dayKeyer(ctx.tz);
      const times = scheduled.filter((ts) => key(ts) === day);
      const entries = times.length ? listEntries(db, ctx.collection.id, { limit: 200, status: 'scheduled', between: [times[0], times.at(-1)], edited: true }) : [];
      if (day < key(new Date())) {
        const near = [-1, 2].map((n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10));
        const live = datedEntries(db, ctx.collection, near[0], near[1]).filter((e) => dayOf(e.day, key) === day).slice(0, 200).map((e) => getEntry(db, ctx.collection.id, e.slug));
        return collectionPage({ ...view, entries: live.map((e) => ({ ...e, edited: hasUnpublishedChanges(e) })), day });
      }
      const drafts = listEntries(db, ctx.collection.id, { limit: 100, status: 'draft' });
      return collectionPage({ ...view, entries, drafts, status: 'scheduled', day });
    }
    if (patterns) return collectionPage({ ...view, entries: [], patterns: { ...patternRows(db, ctx.collection), by } });
    if (month) {
      const [from, to] = [Date.parse(`${month}-01`) - 864e5, Date.parse(`${month}-01`) + 33 * 864e5].map((ms) => new Date(ms).toISOString().slice(0, 10));
      const entries = datedEntries(db, ctx.collection, from, to);
      return collectionPage({ ...view, entries, month });
    }
    const filter = { q, status };
    const trashed = trashCount(db, ctx.collection.id);
    const total = q ? countEntries(db, ctx.collection.id, filter) : counts[status || 'total'];
    const entries = listEntries(db, ctx.collection.id, { limit, offset: (page - 1) * limit, ...filter, edited: true });
    return collectionPage({ ...view, entries, trashed, page, totalPages: Math.max(1, Math.ceil(total / limit)), q, status });
  }

  router.get('/admin/projects/:slug/collections/:cslug', withCollection((req, res, params, ctx, db) => {
    const query = new URL(req.url, 'http://localhost').searchParams;
    if (query.get('view') === 'fields') return html(req, res, 200, fieldsView(ctx, db));
    if (query.get('view') === 'trash') return html(req, res, 200, trashPage({ ...ctx, items: listTrash(db, ctx.collection) }));
    const status = query.get('status') || '';
    const month = query.get('month') || '';
    html(req, res, 200, listView(ctx, db, {
      month: query.get('view') !== 'calendar' ? '' : /^20\d\d-(0[1-9]|1[0-2])$/.test(month) ? month : dayKeyer(ctx.tz)(new Date()).slice(0, 7),
      page: Math.max(1, Number.parseInt(query.get('page') ?? '1', 10) || 1),
      patterns: query.get('view') === 'patterns',
      by: query.get('by') || '',
      q: (query.get('q') || '').trim(),
      status: ['draft', 'published', 'scheduled'].includes(status) ? status : '',
      day: /^\d{4}-\d\d-\d\d$/.test(query.get('day') || '') && !Number.isNaN(Date.parse(query.get('day')!)) ? query.get('day') : '',
    }));
  }));

  // Two segments, so an entry named "schedule" keeps its own URL.
  router.post('/admin/projects/:slug/collections/:cslug/schedule/add', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const entry = getEntry(db, ctx.collection.id, String(form.entry || ''));
    const at = parsePublishAt(form.publish_at);
    const problem = !entry || entry.status !== 'draft' ? 'Choose a draft.' : !at || new Date(at).getTime() <= Date.now() ? 'Choose a time in the future.' : '';
    if (problem) return html(req, res, 400, listView(ctx, db, { status: 'scheduled', notice: { type: 'error', message: problem } }));
    publishEntry(db, entry.id, { at });
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?day=${dayKeyer(ctx.tz)(new Date(at))}`);
  }));

  router.post('/admin/projects/:slug/collections/:cslug/schedule/move', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const slugs = [form.entry ?? []].flat().map(String);
    const days = Number.parseInt(form.days, 10) * (form.direction === 'earlier' ? -1 : 1);
    let notice;
    try {
      if (!slugs.length) throw new Error('Tick the entries to move first.');
      if (!days || Math.abs(days) > 365) throw new Error('Enter 1 to 365 days.');
      const moved = shiftScheduled(db, ctx.collection.id, slugs, days);
      notice = { type: 'success', message: `Moved ${moved} ${moved === 1 ? 'entry' : 'entries'} ${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ${days < 0 ? 'earlier' : 'later'}.` };
    } catch (err) {
      notice = { type: 'error', message: err.message };
    }
    html(req, res, notice.type === 'error' ? 400 : 200, listView(ctx, db, { status: 'scheduled', notice }));
  }));

  // Fields, revisions and delete. Kept off the entry list: fieldUsage reads
  // every entry body, about 150 ms on 4,000 articles.
  function fieldsView(ctx, db, notice = undefined) {
    const collection = getCollection(db, ctx.collection.slug);
    return collectionFieldsPage({ ...ctx, collection, fieldTypes: FIELD_TYPES, collections: listCollections(db), fieldUsage: fieldUsage(db, collection.id, collection.fields.map((f) => f.name)), notice });
  }

  // Impact-check failures (field add/update would break existing entry
  // data) re-render the fields page with the reasons instead of
  // redirecting; force: true (a checkbox in the field form) bypasses it.
  function withFieldGuard(handler) {
    return async (req, res, params, ctx, db) => {
      try {
        await handler(req, res, params, ctx, db);
      } catch (err) {
        if (!(err instanceof SchemaImpactError)) throw err;
        html(req, res, 400, fieldsView(ctx, db, { type: 'error', message: `${err.message} To do it anyway, tick "Save even if existing entries break this rule" and try again.` }));
      }
    };
  }

  router.post('/admin/projects/:slug/collections/:cslug/fields/add', withCollection(withFieldGuard(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const label = (form.label || '').trim();
    const type = FIELD_TYPES.includes(form.type) ? form.type : 'text';
    if (label) addCollectionField(db, ctx.collection.slug, { label, type, name: form.name || '', required: form.required === '1', unique: form.unique === '1', access: form.access || '', force: form.force === '1' });
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?view=fields`);
  })));

  router.post('/admin/projects/:slug/collections/:cslug/fields/update', withCollection(withFieldGuard(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    if (form.field) {
      // Checkboxes send nothing when unchecked, so these map explicitly.
      updateCollectionField(db, ctx.collection.slug, form.field, { ...form, required: form.required === '1', unique: form.unique === '1', multiple: form.multiple === '1', force: form.force === '1' });
    }
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?view=fields`);
  })));

  router.post('/admin/projects/:slug/collections/:cslug/fields/reorder', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const order = (form.order || '').split(',').filter(Boolean);
    if (order.length) reorderCollectionFields(db, ctx.collection.slug, order);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?view=fields`);
  }));

  router.post('/admin/projects/:slug/collections/:cslug/fields/remove', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    if (form.field) removeCollectionField(db, ctx.collection.slug, form.field);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?view=fields`);
  }));

  router.post('/admin/projects/:slug/collections/:cslug/fields/restore', withCollection(withFieldGuard(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    if (form.field) restoreCollectionField(db, ctx.collection.slug, form.field, form.force === '1');
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?view=fields`);
  })));

  router.post('/admin/projects/:slug/collections/:cslug/revisions', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const keep = form.revisions_keep === '' ? null : Math.max(0, Number.parseInt(form.revisions_keep, 10) || 0);
    setCollectionRevisions(db, ctx.collection.slug, keep);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}?view=fields`);
  }));

  router.post('/admin/projects/:slug/collections/:cslug/delete', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    if (form.confirm !== ctx.collection.slug) {
      return html(req, res, 400, fieldsView(ctx, db, { type: 'error', message: 'Type the collection slug exactly to confirm deletion.' }));
    }
    deleteCollection(db, ctx.collection.slug);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections`);
  }));

  // ---- Transfer: export/import + schema-as-code ---------------------------

  const importTmpDir = path.join(config.dataDir, 'tmp');

  function transferCtx(ctx, db) {
    return { ...ctx, collections: listCollections(db), fieldTypes: FIELD_TYPES };
  }

  router.get('/admin/projects/:slug/transfer', withProject((req, res, params, ctx, db) => {
    html(req, res, 200, transferPage(transferCtx(ctx, db)));
  }));

  router.get('/admin/projects/:slug/schema.json', withProject((req, res, params, ctx, db) => {
    json(req, res, 200, exportSchema(db), { 'Content-Disposition': `attachment; filename="${ctx.project.slug}-schema.json"` });
  }));

  router.get('/admin/projects/:slug/export.json', withProject((req, res, params, ctx, db) => {
    json(req, res, 200, exportProject(db, ctx.project), { 'Content-Disposition': `attachment; filename="${ctx.project.slug}-export.json"` });
  }));

  router.get('/admin/projects/:slug/collections/:cslug/export.json', withCollection((req, res, params, ctx, db) => {
    json(req, res, 200, exportCollection(db, ctx.collection), { 'Content-Disposition': `attachment; filename="${ctx.collection.slug}-export.json"` });
  }));

  router.post('/admin/projects/:slug/schema/apply', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    let report;
    try {
      report = applySchema(db, JSON.parse(form.schema || ''), { deleteMissing: form.delete_missing === '1' });
    } catch (err) {
      return html(req, res, 400, transferPage({ ...transferCtx(ctx, db), notice: { type: 'error', message: err instanceof SyntaxError ? 'Schema is not valid JSON.' : err.message } }));
    }
    html(req, res, 200, transferPage({ ...transferCtx(ctx, db), report, notice: { type: 'success', message: 'Schema applied.' } }));
  }));

  router.post('/admin/projects/:slug/import', withProject(async (req, res, params, ctx, db) => {
    let upload;
    try { upload = await readMultipart(req); } catch (err) {
      return html(req, res, 400, transferPage({ ...transferCtx(ctx, db), notice: { type: 'error', message: err.message } }));
    }
    const file = upload.files.file;
    const collection = getCollection(db, upload.fields.collection || '');
    if (!file || !collection) {
      return html(req, res, 400, transferPage({ ...transferCtx(ctx, db), notice: { type: 'error', message: 'Choose a file and a target collection.' } }));
    }
    let parsed;
    try { parsed = parseImportFile(file.filename, file.data); } catch (err) {
      return html(req, res, 400, transferPage({ ...transferCtx(ctx, db), notice: { type: 'error', message: err.message } }));
    }
    // Pending state lives in a temp file, not memory: a restart mid-flow
    // costs nothing, and stale files are plain JSON anyone can delete.
    const importId = randomUUID();
    mkdirSync(importTmpDir, { recursive: true });
    writeFileSync(path.join(importTmpDir, `${importId}.json`), JSON.stringify({ collection: collection.slug, ...parsed }));
    html(req, res, 200, importMappingPage({ ...ctx, collection, importId, sourceFields: parsed.sourceFields, rowCount: parsed.rows.length, fieldTypes: FIELD_TYPES }));
  }));

  function readPendingImport(id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const file = path.join(importTmpDir, `${id}.json`);
    if (!existsSync(file)) return null;
    return { file, ...JSON.parse(readFileSync(file, 'utf8')) };
  }

  function mappingFromForm(form, sourceFields) {
    const mapping = {};
    sourceFields.forEach((s, i) => {
      if (form[`src_${i}`] === s) mapping[s] = form[`map_${i}`] || 'skip';
    });
    return mapping;
  }

  for (const [step, dryRun] of [['check', true], ['apply', false]] as Array<[string, boolean]>) {
    router.post(`/admin/projects/:slug/import/:id/${step}`, withProject(async (req, res, params, ctx, db) => {
      const pending = readPendingImport(params.id);
      const collection = pending && getCollection(db, pending.collection);
      if (!pending || !collection) {
        return html(req, res, 404, transferPage({ ...transferCtx(ctx, db), notice: { type: 'error', message: 'Import session not found. Upload the file again.' } }));
      }
      const form = await readFormBody(req);
      let report;
      try {
        report = applyImport(db, collection.slug, pending.rows, mappingFromForm(form, pending.sourceFields), form.unique || '', { dryRun });
      } catch (err) {
        return html(req, res, 400, importMappingPage({ ...ctx, collection, importId: params.id, sourceFields: pending.sourceFields, rowCount: pending.rows.length, fieldTypes: FIELD_TYPES, notice: { type: 'error', message: err.message } }));
      }
      if (dryRun) {
        return html(req, res, 200, importReportPage({ ...ctx, collection, importId: params.id, report, form }));
      }
      unlinkSync(pending.file);
      html(req, res, 200, transferPage({ ...transferCtx(ctx, db), report, notice: { type: 'success', message: `Imported ${report.created + report.updated} of ${report.total} rows into ${collection.name}.` } }));
    }));
  }

  router.get('/admin/projects/:slug/collections/:cslug/new', withCollection((req, res, params, ctx, db) => {
    html(req, res, 200, entryEditorPage({ ...ctx, entry: null, ...editorMedia(ctx, db) }));
  }));

  router.post('/admin/projects/:slug/collections/:cslug/new', withCollection(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const data = collectFieldValues(ctx.collection, form);
    const errors = validateEntryData(ctx.collection, data, { db });
    if (errors.length) {
      return html(req, res, 400, entryEditorPage({ ...ctx, entry: null, draft: data, ...editorMedia(ctx, db), notice: { type: 'error', message: errors.join(' ') } }));
    }
    const entry = createEntry(db, ctx.collection, { data, slug: (form.entry_slug || '').trim() || undefined });
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}/${entry.slug}`);
  }));

  function withEntry(handler) {
    return withCollection((req, res, params, ctx, db) => {
      const entry = getEntry(db, ctx.collection.id, params.eslug);
      if (!entry) return html(req, res, 404, errorPage({ status: 404, message: 'Entry not found.' }));
      return handler(req, res, params, { ...ctx, entry }, db);
    });
  }

  router.get('/admin/projects/:slug/collections/:cslug/:eslug', withEntry((req, res, params, ctx, db) => {
    html(req, res, 200, entryEditorPage({ ...ctx, revisions: listRevisions(db, ctx.entry.id), ...editorMedia(ctx, db) }));
  }));

  router.post('/admin/projects/:slug/collections/:cslug/:eslug', withEntry(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const data = collectFieldValues(ctx.collection, form);
    // Read again: the entry may have changed while the form body came in.
    const current = getEntry(db, ctx.collection.id, ctx.entry.slug);
    if (!current) return html(req, res, 404, errorPage({ status: 404, message: 'Entry not found.' }));
    // Compared before saving, so text saved by someone else meanwhile is not
    // lost. The page comes back with the new version: a second save goes through.
    if (form.entry_version && form.entry_version !== entryVersion(current)) {
      return html(req, res, 409, entryEditorPage({ ...ctx, entry: { ...current, data }, version: entryVersion(current), unsaved: true, revisions: listRevisions(db, current.id), ...editorMedia(ctx, db), notice: { type: 'error', message: 'Someone else changed this entry after you opened it. Your text is below, not saved yet. Save again to replace their version.' } }));
    }
    const errors = validateEntryData(ctx.collection, data, { db, excludeEntryId: ctx.entry.id });
    if (errors.length) {
      return html(req, res, 400, entryEditorPage({ ...ctx, entry: { ...current, data }, version: entryVersion(current), unsaved: true, revisions: listRevisions(db, ctx.entry.id), ...editorMedia(ctx, db), notice: { type: 'error', message: errors.join(' ') } }));
    }
    updateEntry(db, current, { data });
    let slug = ctx.entry.slug;
    if ((form.entry_slug || '').trim()) slug = renameEntry(db, ctx.entry, form.entry_slug);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}/${slug}`);
  }));

  const entryActions: Array<[string, (db: any, ctx: any, form: any) => string | void, WebhookEvent]> = [
    ['publish', (db, ctx, form) => {
      // datetime-local sends "YYYY-MM-DDTHH:MM" (no zone); the field is labelled UTC.
      // "Publish now" goes live at once, also for an entry that was scheduled.
      const at = form.when === 'now' ? new Date().toISOString() : parsePublishAt(form.publish_at);
      if (at === null || (form.when === 'later' && !at)) return 'Choose a date and time.';
      publishEntry(db, ctx.entry.id, { at });
    }, 'entry.publish'],
    ['unpublish', (db, ctx) => unpublishEntry(db, ctx.entry.id), 'entry.unpublish'],
  ];
  for (const [actionName, fn, webhookEvent] of entryActions) {
    router.post(`/admin/projects/:slug/collections/:cslug/:eslug/${actionName}`, withEntry(async (req, res, params, ctx, db) => {
      const err = fn(db, ctx, await readFormBody(req));
      if (err) return html(req, res, 400, errorPage({ status: 400, message: err }));
      const event = webhookEvent === 'entry.publish' ? publishEvent(ctx.entry, getEntry(db, ctx.collection.id, ctx.entry.slug)) : webhookEvent;
      if (event) triggerWebhook(ctx.project, ctx.collection.slug, ctx.entry.slug, event);
      redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}/${ctx.entry.slug}`);
    }));
  }

  router.post('/admin/projects/:slug/collections/:cslug/:eslug/delete', withEntry(async (req, res, params, ctx, db) => {
    const wasPublished = ctx.entry.status === 'published';
    deleteEntry(db, ctx.entry.id);
    if (wasPublished) {
      triggerWebhook(ctx.project, ctx.collection.slug, ctx.entry.slug, 'entry.delete');
    }
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}`);
  }));

  router.post('/admin/projects/:slug/collections/:cslug/trash/restore', withCollection(async (req, res, params, ctx, db) => {
    const entry = restoreEntry(db, ctx.collection, Number((await readFormBody(req)).id) || 0);
    if (!entry) return html(req, res, 404, errorPage({ status: 404, message: 'This entry is no longer in the trash.' }));
    const event = entry.status === 'published' ? publishEvent(null, entry) : null;
    if (event) triggerWebhook(ctx.project, ctx.collection.slug, entry.slug, event);
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}/${entry.slug}`);
  }));

  router.post('/admin/projects/:slug/collections/:cslug/:eslug/revert', withEntry(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const revisionId = Number.parseInt(form.revision_id, 10);
    try {
      revertToRevision(db, ctx.entry, revisionId);
    } catch (err) {
      return html(req, res, 400, entryEditorPage({ ...ctx, revisions: listRevisions(db, ctx.entry.id), ...editorMedia(ctx, db), notice: { type: 'error', message: err.message } }));
    }
    redirect(req, res, `/admin/projects/${ctx.project.slug}/collections/${ctx.collection.slug}/${ctx.entry.slug}`);
  }));

  // ---- API keys -----------------------------------------------------------

  router.get('/admin/projects/:slug/api-keys', withProject((req, res, params, ctx, db) => {
    html(req, res, 200, apiKeysPage({ ...ctx, keys: listApiKeys(db), collections: listCollections(db), origin: requestOrigin(req).origin, rateLimit: keyRateLimit(db), counterLimit: counterIpLimit(db) }));
  }));

  router.post('/admin/projects/:slug/api-keys', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    const name = (form.name || '').trim();
    if (!name) return redirect(req, res, `/admin/projects/${ctx.project.slug}/api-keys`);
    const mcp = !!form.mcp;
    const createdKey = createApiKey(db, name, form.scope, mcp);
    html(req, res, 200, apiKeysPage({ ...ctx, keys: listApiKeys(db), createdKey, createdKeyMcp: mcp, collections: listCollections(db), origin: requestOrigin(req).origin, rateLimit: keyRateLimit(db), counterLimit: counterIpLimit(db) }));
  }));

  router.post('/admin/projects/:slug/api-keys/:keyId/revoke', withProject(async (req, res, params, ctx, db) => {
    revokeApiKey(db, Number.parseInt(params.keyId, 10));
    redirect(req, res, `/admin/projects/${ctx.project.slug}/api-keys`);
  }));

  router.post('/admin/projects/:slug/api-keys/:keyId/mcp', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    setApiKeyMcp(db, Number.parseInt(params.keyId, 10), form.mcp === '1');
    redirect(req, res, `/admin/projects/${ctx.project.slug}/api-keys`);
  }));

  router.post('/admin/projects/:slug/rate-limit', withProject(async (req, res, params, ctx, db) => {
    const form = await readFormBody(req);
    for (const [field, key] of [['rate_limit_per_min', 'rate_limit_per_min'], ['counter_ip_limit_per_min', 'counter_ip_limit_per_min']]) {
      const n = Number.parseInt(form[field], 10);
      if (Number.isFinite(n) && n >= 0) setMeta(db, key, String(n));
    }
    redirect(req, res, `/admin/projects/${ctx.project.slug}/api-keys`);
  }));

  // ---- Public content API (hot path: no sessions, Bearer key only) --------

  function json(req, res, status, payload, headers = {}) {
    send(req, res, status, JSON.stringify(payload), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  }

  // Project row per write generation: every API/counter/MCP request resolves
  // the project slug, and projects-table writes bump coreDb.gen (db.ts), so
  // create/rename/delete invalidate. Misses are cached too (bounded), so
  // unknown-slug probes stay cheap after the first lookup. Admin routes keep
  // reading through getProjectBySlug directly.
  const projectRowCache = { gen: -1, map: new Map() };
  function apiProjectBySlug(slug) {
    const gen = coreDb.gen ?? 0;
    if (projectRowCache.gen !== gen) {
      projectRowCache.gen = gen;
      projectRowCache.map.clear();
    }
    let p = projectRowCache.map.get(slug);
    if (p === undefined) {
      p = getProjectBySlug(coreDb, slug) ?? null;
      if (projectRowCache.map.size < 1024) projectRowCache.map.set(slug, p);
    }
    return p;
  }

  function apiHandler(handler) {
    return (req, res, params) => {
      const project = apiProjectBySlug(params.project);
      if (!project) return json(req, res, 404, { error: 'not_found' });
      const db = projectDbs.get(project.slug);
      const auth = req.headers.authorization || '';
      const key = auth.startsWith('Bearer ') ? auth.slice(7) : null;
      if (!verifyApiKey(db, key)) return json(req, res, 401, { error: 'unauthorized' });

      // Opaque ETag over the project's content version: publish bumps it, so
      // repeat static-site builds get 304s without touching entries. The
      // scheduled-entry count is folded in so the tag also flips when a
      // future-dated entry goes live (no version bump happens then).
      const ver = contentVersion(db);
      const cid = collectionIdBySlug(db, params.collection, ver);
      if (cid === null) return json(req, res, 404, { error: 'not_found' });
      let etag = apiEtag(db, cid, config.masterKey);
      try {
        const q = req.url.includes('?') ? parseApiQuery(db, params.collection, req.url) : null;
        // An expanded entry changes when its target does, so the tag covers both.
        if (q?.include.length) {
          const tags = q.include.map((f) => { const id = collectionIdBySlug(db, f.collection, ver); return id === null ? '' : apiEtag(db, id, config.masterKey); });
          etag = `"${createHash('sha256').update([etag, ...tags].join()).digest('base64url').slice(0, 16)}"`;
        }
        if (inmMatch(req.headers['if-none-match'], etag)) return send(req, res, 304, '', { ETag: etag });
        const collection = { id: cid };
        return handler(req, res, params, { db, collection, etag, query: q?.query ?? null, include: q?.include ?? [] });
      } catch (err) {
        if (err instanceof QueryError) return json(req, res, 400, { error: 'invalid_query', hint: err.message });
        throw err;
      }
    };
  }

  // filter[<field>]=, sort= and include= on the content routes. The bracket form
  // keeps field names apart from limit, offset and any stray parameter.
  function parseApiQuery(db, collectionSlug, url) {
    const sp = new URL(url, 'http://localhost').searchParams;
    const filters: [string, string][] = [];
    for (const [k, v] of sp) { const m = /^filter\[(.+)\]$/.exec(k); if (m) filters.push([m[1], v]); }
    const sort = sp.get('sort') || '';
    const include = sp.get('include') || '';
    if (!filters.length && !sort && !include) return null;
    const { fields } = counterCollection(db, collectionSlug);
    return { query: filters.length || sort ? listQuery(fields, { filters, sort }) : null, include: includeFields(fields, include) };
  }

  // Per-project limits in requests/min. 0 = disabled. A project with no stored
  // value (created before limits became configurable) keeps the old defaults.
  function limitMeta(db, key, legacy) {
    const v = getMeta(db, key);
    return v === null || v === '' ? legacy : Number(v) || 0;
  }
  const keyRateLimit = (db) => limitMeta(db, 'rate_limit_per_min', DEFAULT_RATE_LIMIT);
  const counterIpLimit = (db) => limitMeta(db, 'counter_ip_limit_per_min', 120);

  // Consume one rate-limit token and set RateLimit-* headers on every
  // response. Returns false after sending the 429 when the bucket is empty.
  function applyRateLimit(req, res, bucketKey, limit) {
    if (!limit) return true;
    const allowed = rateLimitOk(bucketKey, limit);
    for (const [h, v] of Object.entries(rateLimitHeaders(bucketKey, limit))) res.setHeader(h, v);
    if (allowed) return true;
    const retryAfter = retryAfterSeconds(bucketKey, limit);
    json(req, res, 429, { error: 'rate_limited', retry_after: retryAfter }, { 'Retry-After': String(retryAfter) });
    return false;
  }

  // Bearer-key project auth without a collection, for the schema routes.
  // Returns null after responding when auth fails.
  function apiProject(req, res, params, { write = false } = {}) {
    const project = apiProjectBySlug(params.project);
    if (!project) { json(req, res, 404, { error: 'not_found' }); return null; }
    const db = projectDbs.get(project.slug);
    const auth = req.headers.authorization || '';
    const apiKey = verifyApiKey(db, auth.startsWith('Bearer ') ? auth.slice(7) : null);
    if (!apiKey) { json(req, res, 401, { error: 'unauthorized' }); return null; }
    if (write && apiKey.scope !== 'write') {
      json(req, res, 403, { error: 'forbidden', message: 'A write-scope API key is required.' });
      return null;
    }
    return { project, db, apiKey };
  }

  // Schema routes register before the generic :collection routes so the
  // literal segments win the first-match router. (A collection slugged
  // exactly "schema" or "field-types" is shadowed on the list route; the
  // MCP tools still reach it.)

  router.get('/api/v1/:project/schema', (req, res, params) => {
    const ctx = apiProject(req, res, params);
    if (!ctx) return;
    json(req, res, 200, exportSchema(ctx.db));
  });

  // One request tells a client which collections changed: each value is the
  // same ETag the collection's list route sends, so a sync compares tags and
  // refetches only the moved ones. The whole map carries its own ETag too.
  router.get('/api/v1/:project/_version', (req, res, params) => {
    const ctx = apiProject(req, res, params);
    if (!ctx) return;
    const collections = {};
    for (const c of ctx.db.prepare('SELECT id, slug FROM collections ORDER BY slug').all()) collections[c.slug] = apiEtag(ctx.db, c.id, config.masterKey);
    const body = JSON.stringify({ collections });
    const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 16)}"`;
    if (inmMatch(req.headers['if-none-match'], etag)) return send(req, res, 304, '', { ETag: etag });
    send(req, res, 200, body, { 'Content-Type': 'application/json; charset=utf-8', ETag: etag });
  });

  router.get('/api/v1/:project/field-types', (req, res, params) => {
    if (!apiProject(req, res, params)) return;
    json(req, res, 200, describeFieldTypes());
  });

  // OpenAPI 3.1 description of the whole public surface, per project. Built
  // lazily on first request and memoized per (origin, rate limit); imports
  // straight into Postman/Insomnia/Hoppscotch/Swagger UI as a playground.
  const openapiCache = new Map<string, { body: string; gz?: Buffer }>();
  function openapiJson(req, project, db) {
    const origin = requestOrigin(req).origin;
    const rateLimit = keyRateLimit(db);
    const counterLimit = counterIpLimit(db);
    const key = `${project.slug}|${origin}|${rateLimit}|${counterLimit}`;
    let hit = openapiCache.get(key);
    if (!hit) {
      hit = { body: JSON.stringify(buildOpenApi({ origin, project: project.slug, rateLimit, counterLimit })) };
      if (openapiCache.size > 100) openapiCache.clear();
      openapiCache.set(key, hit);
    }
    return hit;
  }

  router.get('/api/v1/:project/openapi.json', (req, res, params) => {
    const ctx = apiProject(req, res, params);
    if (!ctx) return;
    const hit = openapiJson(req, ctx.project, ctx.db);
    send(req, res, 200, hit.body, { 'Content-Type': 'application/json; charset=utf-8' }, hit);
  });

  // Same document behind the admin session, so the API keys page can link a
  // plain browser download without a Bearer header.
  router.get('/admin/projects/:slug/openapi.json', withProject((req, res, params, ctx, db) => {
    const hit = openapiJson(req, ctx.project, db);
    send(req, res, 200, hit.body, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${ctx.project.slug}-openapi.json"`,
    }, hit);
  }));

  // Apply a full schema document, same semantics as the MCP apply_schema
  // tool: match by slug, create or update, replace field lists wholesale.
  // ?delete_missing=1 also deletes collections absent from the document
  // (destructive: their entries go too).
  router.post('/api/v1/:project/schema', async (req, res, params) => {
    const ctx = apiProject(req, res, params, { write: true });
    if (!ctx) return;
    const rateLimit = keyRateLimit(ctx.db);
    if (!applyRateLimit(req, res, `${ctx.project.slug}:${ctx.apiKey.id}`, rateLimit)) return;
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return json(req, res, 400, { error: 'bad_request', message: 'Body must be JSON: {collections: [...]}' });
    }
    const url = new URL(req.url, 'http://localhost');
    try {
      const report = applySchema(ctx.db, body, { deleteMissing: url.searchParams.get('delete_missing') === '1' });
      json(req, res, 200, report);
    } catch (err: any) {
      json(req, res, 400, { error: 'bad_request', message: err.message });
    }
  });

  // Whole-project snapshot: single-file dump of schema + every entry, so a
  // project keeps ONE restorable backup instead of thousands of tracked
  // files. Same shape as the admin export.json.
  // Write scope: the dump holds drafts and scheduled entries.
  router.get('/api/v1/:project/export', (req, res, params) => {
    const ctx = apiProject(req, res, params, { write: true });
    if (!ctx) return;
    json(req, res, 200, exportProject(ctx.db, ctx.project));
  });

  // Rehydrate a project from an export dump (disaster recovery / bootstrap).
  // Write-scope key. Non-destructive upsert by slug; ?delete_missing=1 only
  // forwards to the schema apply. Round-trips GET /export.
  router.post('/api/v1/:project/import', async (req, res, params) => {
    const ctx = apiProject(req, res, params, { write: true });
    if (!ctx) return;
    const rateLimit = keyRateLimit(ctx.db);
    if (!applyRateLimit(req, res, `${ctx.project.slug}:${ctx.apiKey.id}`, rateLimit)) return;
    let body;
    try {
      body = JSON.parse(await readBody(req, { limit: 64 * 1024 * 1024 }));
    } catch (err: any) {
      const message = err?.code === 'body_too_large' ? 'Dump exceeds 64 MB.' : 'Body must be a Boring CMS project export (JSON).';
      return json(req, res, 400, { error: 'bad_request', message });
    }
    const url = new URL(req.url, 'http://localhost');
    try {
      const report = restoreProject(ctx.db, body, { deleteMissing: url.searchParams.get('delete_missing') === '1' });
      json(req, res, 200, report);
    } catch (err: any) {
      json(req, res, 400, { error: 'bad_request', message: err.message });
    }
  });

  // Bulk cosmetic ref swap: replace exact URLs across every entry without
  // moving updated_at (so sitemap lastmod stays frozen). Write-scope key.
  // Body: {pairs: [{old, new}], dry_run?}. Same semantics as the MCP tool.
  router.post('/api/v1/:project/rewrite-refs', async (req, res, params) => {
    const ctx = apiProject(req, res, params, { write: true });
    if (!ctx) return;
    const rateLimit = keyRateLimit(ctx.db);
    if (!applyRateLimit(req, res, `${ctx.project.slug}:${ctx.apiKey.id}`, rateLimit)) return;
    let body;
    try {
      body = JSON.parse(await readBody(req, { limit: MCP_BODY_LIMIT }));
    } catch {
      return json(req, res, 400, { error: 'bad_request', message: 'Body must be JSON: {pairs: [{old, new}], dry_run?}' });
    }
    try {
      json(req, res, 200, bulkRewriteRefs(ctx.db, body?.pairs, { dryRun: !!body?.dry_run }));
    } catch (err: any) {
      json(req, res, 400, { error: 'bad_request', message: err.message });
    }
  });

  // Generic tool endpoint: every MCP tool, callable over plain REST with a
  // Bearer key (no JSON-RPC framing, no separate MCP-access grant needed). It
  // dispatches through the SAME TOOLS registry the /mcp endpoint serves, so a
  // tool added there is reachable here automatically and the two transports
  // cannot drift apart. Body is the tool's arguments object. Write tools need a
  // write-scope key (enforced inside callTool). Registered before the generic
  // :collection routes so the literal "call" segment is unambiguous.
  router.post('/api/v1/:project/call/:tool', async (req, res, params) => {
    const ctx = apiProject(req, res, params);
    if (!ctx) return;
    const rateLimit = keyRateLimit(ctx.db);
    if (!applyRateLimit(req, res, `${ctx.project.slug}:${ctx.apiKey.id}`, rateLimit)) return;
    let args;
    try {
      args = JSON.parse(await readBody(req, { limit: MCP_BODY_LIMIT }));
    } catch (err: any) {
      if (err?.code === 'body_too_large') {
        return json(req, res, 413, { error: 'body_too_large', limit_bytes: MCP_BODY_LIMIT }, { Connection: 'close' });
      }
      return json(req, res, 400, { error: 'bad_request', message: 'Body must be a JSON object of tool arguments.' });
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      return json(req, res, 400, { error: 'bad_request', message: 'Body must be a JSON object of tool arguments.' });
    }
    try {
      const result = await callTool(ctx.db, params.tool, args, ctx.apiKey.scope, {
        uploadMedia: (a) => apiUploadMedia(ctx.project, ctx.db, a),
        onWebhook: (event: WebhookEvent, collectionSlug: string, entrySlug: string) => {
          triggerWebhook(ctx.project, collectionSlug, entrySlug, event);
        },
      });
      json(req, res, 200, result);
    } catch (err: any) {
      if (err instanceof UnknownToolError) return json(req, res, 404, { error: 'unknown_tool', message: err.message });
      if (err instanceof ToolScopeError) return json(req, res, 403, { error: 'forbidden', message: err.message });
      if (err instanceof ToolError) return json(req, res, 422, { error: 'tool_error', message: err.message });
      throw err;
    }
  });

  // Serialized list bodies (and their gzip). Single-entry reads stay uncached: one indexed lookup, and measured slower with a cache. Keyed by
  // etag and URL, valid for one db.gen: etag covers scheduled go-live, gen
  // covers every other write that can change output (draft edits move
  // updated_at). Any write drops the lot, so it can never serve stale data.
  const respCache = new WeakMap<object, { gen: number; bytes: number; map: Map<string, { body: string; gz?: Buffer }> }>();
  // ponytail: whole-map reset on overflow, LRU if hot pages keep getting evicted
  const RESP_CACHE_BYTES = 32 * 1024 * 1024; // per db: unbounded pages held 1.2 GB on prod
  function cachedJson(req, res, db, etag, make: () => any) {
    let c = respCache.get(db);
    if (!c || c.gen !== (db.gen ?? 0) || c.map.size > 500 || c.bytes > RESP_CACHE_BYTES) respCache.set(db, (c = { gen: db.gen ?? 0, bytes: 0, map: new Map() }));
    const cacheKey = etag + req.url;
    let hit = c.map.get(cacheKey);
    if (!hit) {
      const payload = make();
      if (!payload) return false;
      hit = { body: JSON.stringify(payload) };
      if (hit.body.length < 1_000_000) { c.map.set(cacheKey, hit); c.bytes += hit.body.length; }
    }
    send(req, res, 200, hit.body, { 'Content-Type': 'application/json; charset=utf-8', ETag: etag }, hit);
    return true;
  }

  // ---- Counter fields ------------------------------------------------------
  // Public fields (default) take votes without a key: one +1/-1 per visitor,
  // per-IP rate limited, CORS open. Private ("key") fields need a write key
  // and take a step of `by` (default 1). Counts are never part of the entry
  // payload, so voting does not touch ETags, revisions or webhooks.

  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' };
  const collFieldCache = new WeakMap<object, { gen: number; map: Map<string, any> }>();

  function counterCollection(db, slug) {
    let e = collFieldCache.get(db);
    if (!e || e.gen !== (db.gen ?? 0)) collFieldCache.set(db, (e = { gen: db.gen ?? 0, map: new Map() }));
    let c = e.map.get(slug);
    if (c === undefined) {
      c = getCollection(db, slug) ?? null;
      e.map.set(slug, c);
    }
    return c;
  }

  // Published entry id per write generation for the counter hot path. Only
  // hits are cached: a miss can flip to a hit with no write when a scheduled
  // entry's publish time passes, so misses always re-query. A hit can only
  // flip back via a write, which bumps db.gen and drops the map.
  const entryIdCache = new WeakMap<object, { gen: number; map: Map<string, number> }>();
  function publishedEntryId(db, collectionId, slug) {
    if (db.gen === undefined) {
      return db.prepare("SELECT id FROM entries WHERE collection_id = ? AND slug = ? AND status = 'published' AND published_at <= datetime('now')").get(collectionId, slug)?.id ?? null;
    }
    let e = entryIdCache.get(db);
    if (!e || e.gen !== db.gen) entryIdCache.set(db, (e = { gen: db.gen, map: new Map() }));
    const k = `${collectionId}:${slug}`;
    let id = e.map.get(k);
    if (id === undefined) {
      id = db.prepare("SELECT id FROM entries WHERE collection_id = ? AND slug = ? AND status = 'published' AND published_at <= datetime('now')").get(collectionId, slug)?.id ?? null;
      if (id !== null && e.map.size < 4096) e.map.set(k, id);
    }
    return id;
  }

  function counterCtx(req, res, params) {
    const project = apiProjectBySlug(params.project);
    if (!project) { json(req, res, 404, { error: 'not_found' }, CORS); return null; }
    const db = projectDbs.get(project.slug);
    const collection = counterCollection(db, params.collection);
    if (!collection) { json(req, res, 404, { error: 'not_found' }, CORS); return null; }
    const auth = req.headers.authorization || '';
    const apiKey = auth.startsWith('Bearer ') ? verifyApiKey(db, auth.slice(7)) : null;
    return { project, db, collection, apiKey };
  }

  function clientIp(req) {
    // Last hop: the only entry the nearest proxy wrote. Earlier ones are client-supplied.
    const fwd = config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : '';
    return fwd || req.socket.remoteAddress || '';
  }

  for (const path of ['/api/v1/:project/:collection/:entry/counters/:field/:key', '/api/v1/:project/:collection/:entry/counters/:field', '/api/v1/:project/:collection/:entry/counters', '/api/v1/:project/:collection/counters']) {
    router.add('OPTIONS', path, (req, res) => send(req, res, 204, '', CORS));
  }

  router.post('/api/v1/:project/:collection/:entry/counters/:field', (req, res, params) => {
    const ctx = counterCtx(req, res, params);
    if (!ctx) return;
    const field = ctx.collection.fields.find((f) => f.name === params.field && f.type === 'counter');
    if (!field) return json(req, res, 404, { error: 'not_found' }, CORS);
    const isKey = field.access === 'key';
    if (isKey) {
      if (!ctx.apiKey) return json(req, res, 401, { error: 'unauthorized' }, CORS);
      if (ctx.apiKey.scope !== 'write') return json(req, res, 403, { error: 'forbidden', message: 'A write-scope API key is required.' }, CORS);
    }
    const ip = clientIp(req);
    const ipLimit = isKey ? 0 : counterIpLimit(ctx.db);
    if (ipLimit && !rateLimitOk(`ctr:${ip}`, ipLimit)) {
      const retryAfter = retryAfterSeconds(`ctr:${ip}`, ipLimit);
      return json(req, res, 429, { error: 'rate_limited', retry_after: retryAfter }, { ...CORS, 'Retry-After': String(retryAfter) });
    }
    const url = new URL(req.url, 'http://localhost');
    const dir = url.searchParams.get('dir') ?? 'up';
    if (dir !== 'up' && dir !== 'down') return json(req, res, 400, { error: 'bad_request', message: 'dir must be "up" or "down".' }, CORS);
    const entryId = publishedEntryId(ctx.db, ctx.collection.id, params.entry);
    if (entryId === null) return json(req, res, 404, { error: 'not_found' }, CORS);
    if (isKey) {
      const by = Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('by') ?? '1', 10) || 1));
      return json(req, res, 200, counters.add(ctx.project.slug, ctx.db, entryId, field.name, dir === 'up' ? by : 0, dir === 'down' ? by : 0), CORS);
    }
    json(req, res, 200, counters.vote(ctx.project.slug, ctx.db, entryId, field.name, ip, String(req.headers['user-agent'] ?? ''), dir === 'down'), CORS);
  });

  // Counter map vote: same access, rate limit and dedupe as counter votes,
  // one count per key. "group:option" keys switch within the group.
  const MAP_KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
  router.post('/api/v1/:project/:collection/:entry/counters/:field/:key', (req, res, params) => {
    const ctx = counterCtx(req, res, params);
    if (!ctx) return;
    const field = ctx.collection.fields.find((f) => f.name === params.field && f.type === 'countermap');
    if (!field) return json(req, res, 404, { error: 'not_found' }, CORS);
    const isKey = field.access === 'key';
    if (isKey) {
      if (!ctx.apiKey) return json(req, res, 401, { error: 'unauthorized' }, CORS);
      if (ctx.apiKey.scope !== 'write') return json(req, res, 403, { error: 'forbidden', message: 'A write-scope API key is required.' }, CORS);
    }
    const ip = clientIp(req);
    const ipLimit = isKey ? 0 : counterIpLimit(ctx.db);
    if (ipLimit && !rateLimitOk(`ctr:${ip}`, ipLimit)) {
      const retryAfter = retryAfterSeconds(`ctr:${ip}`, ipLimit);
      return json(req, res, 429, { error: 'rate_limited', retry_after: retryAfter }, { ...CORS, 'Retry-After': String(retryAfter) });
    }
    const key = params.key;
    if (!MAP_KEY_RE.test(key)) return json(req, res, 400, { error: 'bad_request', message: 'key must be 1-64 characters of A-Z a-z 0-9 _ . : -' }, CORS);
    const entryId = publishedEntryId(ctx.db, ctx.collection.id, params.entry);
    if (entryId === null) return json(req, res, 404, { error: 'not_found' }, CORS);
    const maxKeys = mapMaxKeys(field);
    let out;
    if (isKey) {
      const n = Number.parseInt(new URL(req.url, 'http://localhost').searchParams.get('by') ?? '1', 10) || 1;
      out = counters.addKey(ctx.project.slug, ctx.db, entryId, field.name, key, maxKeys, Math.min(1000, Math.max(-1000, n)));
    } else {
      out = counters.voteKey(ctx.project.slug, ctx.db, entryId, field.name, key, maxKeys, ip, String(req.headers['user-agent'] ?? ''));
    }
    if (!out) return json(req, res, 409, { error: 'key_limit', message: `Key limit reached: this field holds at most ${maxKeys} keys per entry.` }, CORS);
    json(req, res, 200, out, CORS);
  });

  // Counter totals for a set of published entries. Private fields are only
  // included for callers with a valid key.
  function readCounters(ctx, rows) {
    const fields = ctx.collection.fields.filter((f) => isCounterType(f.type) && (f.access !== 'key' || ctx.apiKey));
    const out = {};
    for (const r of rows) {
      const o = {};
      for (const f of fields) o[f.name] = f.type === 'countermap' ? counters.readMap(ctx.project.slug, ctx.db, r.id, f.name) : counters.read(ctx.project.slug, ctx.db, r.id, f.name);
      out[r.slug] = o;
    }
    return out;
  }

  // Registered before /:collection/:entry so "counters" is not read as an entry slug.
  router.get('/api/v1/:project/:collection/counters', (req, res, params) => {
    const ctx = counterCtx(req, res, params);
    if (!ctx) return;
    const slugs = (new URL(req.url, 'http://localhost').searchParams.get('slugs') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 100);
    if (!slugs.length) return json(req, res, 400, { error: 'bad_request', message: 'slugs is required (comma-separated, max 100).' }, CORS);
    const rows = ctx.db.prepare(`SELECT id, slug FROM entries WHERE collection_id = ? AND status = 'published' AND published_at <= datetime('now') AND slug IN (${slugs.map(() => '?').join(',')})`).all(ctx.collection.id, ...slugs);
    json(req, res, 200, { items: readCounters(ctx, rows) }, { ...CORS, 'Cache-Control': 'no-cache' });
  });

  router.get('/api/v1/:project/:collection/:entry/counters', (req, res, params) => {
    const ctx = counterCtx(req, res, params);
    if (!ctx) return;
    const entryId = publishedEntryId(ctx.db, ctx.collection.id, params.entry);
    if (entryId === null) return json(req, res, 404, { error: 'not_found' }, CORS);
    json(req, res, 200, readCounters(ctx, [{ id: entryId, slug: params.entry }])[params.entry], { ...CORS, 'Cache-Control': 'no-cache' });
  });


  router.get('/api/v1/:project/:collection', apiHandler((req, res, params, { db, collection, etag, query, include }) => {
    const url = new URL(req.url, 'http://localhost');
    const limit = url.searchParams.get('limit') ?? '50';
    const offset = url.searchParams.get('offset') ?? '0';
    const updatedSince = url.searchParams.get('updated_since') ?? '';
    if (updatedSince && Number.isNaN(new Date(updatedSince).getTime())) {
      return json(req, res, 400, { error: 'invalid_updated_since', hint: 'ISO 8601 or "YYYY-MM-DD HH:MM:SS" (UTC)' });
    }
    cachedJson(req, res, db, etag, () => ({ items: expandRelations(db, listPublished(db, collection.id, { limit, offset, updatedSince, query }), include), total: countPublished(db, collection.id, updatedSince, query) }));
  }));

  router.get('/api/v1/:project/:collection/:entry', apiHandler((req, res, params, { db, collection, etag, include }) => {
    // Same response cache as the list route: repeat single-entry reads skip
    // the SELECT, JSON.stringify and gzip until a write or ETag flip. A miss
    // (404) is never cached, so a scheduled entry going live shows up.
    if (!cachedJson(req, res, db, etag, () => { const item = getPublished(db, collection.id, params.entry); return item && expandRelations(db, [item], include)[0]; })) {
      json(req, res, 404, { error: 'not_found' });
    }
  }));

  // Media upload for headless clients: multipart POST, same Bearer key auth
  // as MCP, write scope required. Unauthenticated requests get a bare 401
  // before the body is parsed. Fields: file (required), path (optional
  // folder prefix), storage, variants=1.
  router.post('/api/v1/:project/media', async (req, res, params) => {
    const project = apiProjectBySlug(params.project);
    if (!project) return json(req, res, 404, { error: 'not_found' });
    const db = projectDbs.get(project.slug);
    const auth = req.headers.authorization || '';
    const apiKey = verifyApiKey(db, auth.startsWith('Bearer ') ? auth.slice(7) : null);
    if (!apiKey) return json(req, res, 401, { error: 'unauthorized' });
    if (apiKey.scope !== 'write') return json(req, res, 403, { error: 'forbidden', message: 'A write-scope API key is required.' });
    const rateLimit = keyRateLimit(db);
    if (!applyRateLimit(req, res, `${project.slug}:${apiKey.id}`, rateLimit)) return;
    let upload;
    try {
      upload = await readMultipart(req);
    } catch (err: any) {
      return json(req, res, 400, { error: 'bad_request', message: err.message });
    }
    const file = upload.files.file;
    if (!file) return json(req, res, 400, { error: 'bad_request', message: 'Multipart field "file" is required.' });
    try {
      const result = await apiUploadMedia(project, db, {
        filename: file.filename,
        mime: file.mime,
        data: file.data,
        path: upload.fields.path || '',
        storage: upload.fields.storage || '',
        variants: upload.fields.variants === '1',
      });
      json(req, res, 200, result);
    } catch (err) {
      if (err instanceof ToolError) return json(req, res, 400, { error: 'bad_request', message: err.message });
      throw err;
    }
  });

  // ---- MCP endpoint (per project, Bearer key, JSON-RPC over POST) ---------

  // Streamable HTTP clients probe GET for an SSE stream; 405 tells them this
  // server is POST-only (the spec's answer) instead of a misleading 404.
  router.get('/mcp/:project', (req, res) => json(req, res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' }));

  router.post('/mcp/:project', async (req, res, params) => {
    const project = apiProjectBySlug(params.project);
    if (!project) return json(req, res, 404, { error: 'not_found' });
    const db = projectDbs.get(project.slug);
    const auth = req.headers.authorization || '';
    const apiKey = verifyApiKey(db, auth.startsWith('Bearer ') ? auth.slice(7) : null);
    if (!apiKey) return json(req, res, 401, { error: 'unauthorized' });
    if (!apiKey.mcp) return json(req, res, 403, { error: 'forbidden', message: 'This API key does not have MCP access enabled.' });
    const rateLimit = keyRateLimit(db);
    if (!applyRateLimit(req, res, `${project.slug}:${apiKey.id}`, rateLimit)) return;
    let message;
    try {
      message = JSON.parse(await readBody(req, { limit: MCP_BODY_LIMIT }));
    } catch (err: any) {
      if (err?.code === 'body_too_large') {
        // The unread rest of the body poisons the socket for keep-alive
        // reuse, so tell the client this connection is done.
        return json(req, res, 413, { error: 'body_too_large', limit_bytes: MCP_BODY_LIMIT }, { Connection: 'close' });
      }
      return json(req, res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } });
    }
    const response = await handleMcp(db, project.name, message, apiKey.scope, {
      uploadMedia: (args) => apiUploadMedia(project, db, args),
      onWebhook: (event: WebhookEvent, collectionSlug: string, entrySlug: string) => {
        triggerWebhook(project, collectionSlug, entrySlug, event);
      },
    });
    if (response === null) return send(req, res, 202, '', {});
    json(req, res, 200, response);
  });

  // ---- Static files -------------------------------------------------------

  function serveStatic(req, res, pathname) {
    const rel = pathname.replace(/^\/public\//, '');
    if (rel.includes('..')) return html(req, res, 400, errorPage({ status: 400, message: 'Bad request.' }));
    const filePath = path.join(publicDir, rel);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      return html(req, res, 404, errorPage({ status: 404, message: 'Not found.' }));
    }
    const ext = path.extname(filePath);
    const type = { '.css': 'text/css', '.js': 'application/javascript' }[ext] || 'application/octet-stream';
    // Versioned URLs (?v=mtime, emitted by views) cache forever; bare URLs
    // revalidate so a deploy without a version bump still shows up.
    const versioned = new URL(req.url, 'http://localhost').searchParams.has('v');
    res.setHeader('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'no-cache');
    const mtime = statSync(filePath).mtime;
    res.setHeader('Last-Modified', mtime.toUTCString());
    if (!versioned && req.headers['if-modified-since'] === mtime.toUTCString()) {
      res.writeHead(304);
      return res.end();
    }
    const ms = performance.now() - req._start;
    res.setHeader('Server-Timing', `total;dur=${ms.toFixed(2)}`);
    res.setHeader('Content-Type', type);
    // gzip css/js on the fly (stdlib zlib). Cheap: cached immutably, so a client
    // pays it once. Other types (fonts, wasm) stream as-is.
    if ((ext === '.css' || ext === '.js') && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.writeHead(200);
      return createReadStream(filePath).pipe(createGzip()).pipe(res);
    }
    res.writeHead(200);
    createReadStream(filePath).pipe(res);
  }

  // ---- Dispatch -------------------------------------------------------------

  let hasUsers = false;
  const server: any = http.createServer((req: any, res) => {
    req._start = performance.now();
    // Hot path skips WHATWG URL: the router only needs the raw path, handlers
    // that want query params parse their own URL. Dot-segments are not
    // normalized here; serveStatic rejects '..' and no route matches one.
    const qi = req.url.indexOf('?');
    const pathname = qi === -1 ? req.url : req.url.slice(0, qi);

    if (pathname.startsWith('/public/')) {
      return serveStatic(req, res, pathname);
    }

    // First-run gate: no admin user yet, everything (except /setup) goes there.
    // Users are never deleted, so once one exists the COUNT(*) is skipped.
    if (!hasUsers) {
      if (userCount(coreDb) === 0) {
        if (pathname !== '/setup') return redirect(req, res, '/setup');
      } else {
        hasUsers = true;
      }
    }

    // Admin UI and keyed API only: nothing here is for crawlers.
    if (pathname === '/robots.txt') return send(req, res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400', 'X-Robots-Tag': 'noindex' });

    if (pathname === '/') {
      return redirect(req, res, '/admin/projects');
    }

    // Content API and MCP requests feed the home page stats. Unknown project
    // slugs are skipped, so probes cannot grow the table.
    const call = /^\/(?:api\/v1|(mcp))\/([^/]+)/.exec(pathname);
    if (call) {
      res.on('finish', () => {
        const project = apiProjectBySlug(call[2]);
        if (project) stats.record(project.slug, call[1] ? 'mcp' : 'api', res.statusCode, performance.now() - req._start);
      });
    }

    const match = router.match(req.method, pathname);
    if (!match) {
      return html(req, res, 404, errorPage({ status: 404, message: 'Not found.' }));
    }

    // new Promise also catches a synchronous throw, which would otherwise end the process.
    new Promise((resolve) => resolve(match.handler(req, res, match.params))).catch((err) => {
      console.error(err);
      if (!res.headersSent) {
        html(req, res, 500, errorPage({ status: 500, message: 'Something went wrong.' }));
      }
    });
  });

  server.coreDb = coreDb;
  server.projectDbs = projectDbs;
  server.stats = stats;
  server.goLiveTick = goLiveTick;
  server.appConfig = config;
  server.setupToken = userCount(coreDb) === 0 ? setupToken : null;

  server.closeAll = () => {
    counters.stop();
    stats.stop();
    clearInterval(goLiveTimer);
    projectDbs.closeAll();
    coreDb.close();
  };

  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const port = app.appConfig.port;
  // Port taken? Say so and exit. Never silently pick another port.
  app.on('error', (err: any) => {
    if (err.code !== 'EADDRINUSE') throw err;
    console.error(`Port ${port} is already in use. Set a free PORT (e.g. PORT=3423) in .env or the environment.`);
    process.exit(1);
  });
  app.listen(port, () => {
    console.log(`Boring CMS listening on http://localhost:${port}`);
    if (app.setupToken) console.log(`Setup token (not needed on localhost): ${app.setupToken}`);
  });
}
