// Request stats for the home page. Counting is a few additions in memory; one
// small write per project and minute persists them, never a write per request.
// A crash loses at most the last minute.

const FLUSH_MS = 60 * 1000;
const KEEP_DAYS = 90;
// ponytail: half-hour slots line up with every timezone except the few on a
// 45 minute offset, whose "today" can be off by 15 minutes.
export const SLOT_MS = 30 * 60 * 1000;
const BUCKETS = 32;
const FIRST = 0.25;
const RATIO = 1.35;

export type Totals = { n: number; errors: number; notModified: number; ms: number; hist: Uint32Array };
export type StatRow = Totals & { slot: number; project: string; kind: string };

export const emptyTotals = (): Totals => ({ n: 0, errors: 0, notModified: 0, ms: 0, hist: new Uint32Array(BUCKETS) });

export function addTotals(into: Totals, t: Totals): Totals {
  into.n += t.n;
  into.errors += t.errors;
  into.notModified += t.notModified;
  into.ms += t.ms;
  for (let i = 0; i < BUCKETS; i++) into.hist[i] += t.hist[i];
  return into;
}

function bucket(ms: number): number {
  return ms <= FIRST ? 0 : Math.min(BUCKETS - 1, Math.ceil(Math.log(ms / FIRST) / Math.log(RATIO)));
}

// Response time that share p of the requests stayed under, interpolated inside
// its bucket. null without requests.
export function percentile(t: Totals, p: number): number | null {
  if (!t.n) return null;
  const target = t.n * p;
  let seen = 0;
  for (let i = 0; i < BUCKETS; i++) {
    if (!t.hist[i] || seen + t.hist[i] < target) { seen += t.hist[i]; continue; }
    const top = FIRST * RATIO ** i;
    const low = i ? top / RATIO : 0;
    return low + (top - low) * ((target - seen) / t.hist[i]);
  }
  return FIRST * RATIO ** (BUCKETS - 1);
}

export function createStats(coreDb: any, now: () => number = Date.now) {
  const pending = new Map<string, StatRow>(); // not written yet
  // Finished days per project for summarize(), so a page view reads two days
  // of rows, not a month. id = timezone and date.
  const past: { id: string; days: ({ day: string; project: string } & Totals)[] } = { id: '', days: [] };
  const minutes = new Float64Array(60); // requests in each of the last 60 minutes
  let lastMinute = Math.floor(now() / 60000);

  // Clears the minutes that passed without a request.
  function tick(): number {
    const m = Math.floor(now() / 60000);
    for (let i = Math.max(lastMinute + 1, m - 59); i <= m; i++) minutes[i % 60] = 0;
    lastMinute = Math.max(m, lastMinute);
    return m;
  }

  function record(project: string, kind: string, status: number, ms: number): void {
    const slot = Math.floor(now() / SLOT_MS);
    const id = `${slot}\0${project}\0${kind}`;
    let row = pending.get(id);
    if (!row) pending.set(id, (row = { slot, project, kind, ...emptyTotals() }));
    row.n++;
    row.ms += ms;
    if (status >= 500) row.errors++;
    else if (status === 304) row.notModified++;
    row.hist[bucket(ms)]++;
    minutes[tick() % 60]++;
  }

  const fromDb = (r: any): StatRow => ({ slot: r.slot, project: r.project, kind: r.kind, n: r.n, errors: r.errors, notModified: r.not_modified, ms: r.ms, hist: new Uint32Array(new Uint8Array(r.hist).buffer) });

  function flush(): void {
    if (!pending.size) return;
    const get = coreDb.prepare('SELECT * FROM request_stats WHERE slot = ? AND project = ? AND kind = ?');
    const put = coreDb.prepare('INSERT OR REPLACE INTO request_stats (slot, project, kind, n, errors, not_modified, ms, hist) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    coreDb.exec('BEGIN');
    try {
      for (const row of pending.values()) {
        const old = get.get(row.slot, row.project, row.kind);
        const t = old ? addTotals(fromDb(old), row) : row;
        put.run(row.slot, row.project, row.kind, t.n, t.errors, t.notModified, t.ms, new Uint8Array(t.hist.buffer));
      }
      // Rows past the keep time fold into slot 0, so the all-time total stays right.
      const cutoff = Math.floor((now() - KEEP_DAYS * 864e5) / SLOT_MS);
      for (const old of coreDb.prepare('SELECT * FROM request_stats WHERE slot > 0 AND slot < ?').all(cutoff).map(fromDb)) {
        const sum = get.get(0, old.project, old.kind);
        if (sum) addTotals(old, fromDb(sum));
        put.run(0, old.project, old.kind, old.n, old.errors, old.notModified, old.ms, new Uint8Array(old.hist.buffer));
      }
      coreDb.prepare('DELETE FROM request_stats WHERE slot > 0 AND slot < ?').run(cutoff);
      coreDb.exec('COMMIT');
      pending.clear();
    } catch (err) {
      coreDb.exec('ROLLBACK');
      throw err;
    }
  }

  // Saved rows since a time plus the ones still in memory. A slot can appear
  // twice, callers sum.
  function since(ms: number): StatRow[] {
    const slot = Math.floor(ms / SLOT_MS);
    return [...coreDb.prepare('SELECT * FROM request_stats WHERE slot >= ?').all(slot).map(fromDb), ...[...pending.values()].filter((r) => r.slot >= slot)];
  }

  // Requests ever counted, and the first day of counting (null once old rows
  // were folded together).
  function allTime(): { n: number; from: number | null } {
    const r = coreDb.prepare('SELECT COALESCE(SUM(n), 0) AS n, MIN(slot) AS slot FROM request_stats').get();
    let n = r.n;
    for (const p of pending.values()) n += p.n;
    return { n, from: r.slot ? r.slot * SLOT_MS : r.slot === 0 ? null : now() };
  }

  // Requests per minute for the last hour, oldest first, current minute last.
  function lastHour(): number[] {
    const m = tick();
    return Array.from({ length: 60 }, (_, i) => minutes[(m - 59 + i) % 60]);
  }

  function forget(project: string): void {
    for (const [id, r] of pending) if (r.project === project) pending.delete(id);
    coreDb.prepare('DELETE FROM request_stats WHERE project = ?').run(project);
    past.id = '';
  }

  const timer = setInterval(() => { try { flush(); } catch (err) { console.error('request stats not saved:', err); } }, FLUSH_MS);
  timer.unref?.();

  return { past, record, flush, since, allTime, lastHour, forget, stop: () => { clearInterval(timer); flush(); } };
}

// Slot -> "YYYY-MM-DD HH" in a timezone. Formatting is the slow part of a
// summary, so results are kept for the last timezone used.
let hourCache = { tz: '', map: new Map<number, string>() };
function hourKeyer(tz: string): (slot: number) => string {
  if (hourCache.tz !== tz || hourCache.map.size > 20000) hourCache = { tz, map: new Map() };
  const { map } = hourCache;
  const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' };
  let f: Intl.DateTimeFormat;
  try { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: tz }); } catch { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: 'UTC' }); }
  return (slot) => {
    let k = map.get(slot);
    if (!k) map.set(slot, (k = f.format(new Date(slot * SLOT_MS)).replace(', ', ' ')));
    return k;
  };
}

// Everything the home page shows about requests, in the reader's timezone.
export function summarize(stats: ReturnType<typeof createStats>, tz: string, now = Date.now()) {
  const hour = hourKeyer(tz);
  const nowKey = hour(Math.floor(now / SLOT_MS));
  const today = nowKey.slice(0, 10);
  const dayBefore = (n: number) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  const days = Array.from({ length: 30 }, (_, i) => dayBefore(29 - i));
  const perDay = new Map(days.map((d) => [d, emptyTotals()]));
  const hours = Array.from({ length: 24 }, emptyTotals);
  const yesterdayHours = Array.from({ length: 24 }, emptyTotals);
  const month = emptyTotals();
  let mcpToday = 0;
  const nowHour = Number(nowKey.slice(11, 13));
  const projects = new Map<string, { today: Totals; month: number; days: number[]; soFar: number; before: number }>();
  const yesterday = dayBefore(1);
  const { past } = stats;
  if (past.id !== tz + today) {
    const sums = new Map<string, { day: string; project: string } & Totals>();
    for (const r of stats.since(now - 32 * 864e5)) {
      const day = hour(r.slot).slice(0, 10);
      if (day >= yesterday) continue;
      const id = `${day}\0${r.project}`;
      if (!sums.has(id)) sums.set(id, { day, project: r.project, ...emptyTotals() });
      addTotals(sums.get(id)!, r);
    }
    past.days = [...sums.values()];
    past.id = tz + today;
  }
  const recent = stats.since(now - 50 * 36e5)
    .map((r) => { const k = hour(r.slot); return { ...r, day: k.slice(0, 10), h: Number(k.slice(11, 13)) }; })
    .filter((r) => r.day >= yesterday);
  for (const r of [...past.days.map((d) => ({ ...d, h: 0, kind: '' })), ...recent]) {
    const { day, h } = r;
    let p = projects.get(r.project);
    if (!p) projects.set(r.project, (p = { today: emptyTotals(), month: 0, days: new Array(15).fill(0), soFar: 0, before: 0 }));
    const total = perDay.get(day);
    if (total) addTotals(total, r);
    if (day.slice(0, 7) === today.slice(0, 7)) { addTotals(month, r); p.month += r.n; }
    const back = 14 - Math.round((Date.parse(today) - Date.parse(day)) / 864e5);
    if (back >= 0) p.days[back] += r.n;
    if (day === today) {
      if (h < nowHour) p.soFar += r.n;
      addTotals(hours[h], r);
      addTotals(p.today, r);
      if (r.kind === 'mcp') mcpToday += r.n;
    } else if (day === yesterday) {
      if (h < nowHour) p.before += r.n;
      addTotals(yesterdayHours[h], r);
    }
  }
  // Yesterday up to the current hour, so the comparison is fair in the morning.
  const yesterdaySoFar = yesterdayHours.slice(0, nowHour).reduce((n, t) => n + t.n, 0);
  const todaySoFar = hours.slice(0, nowHour).reduce((n, t) => n + t.n, 0);
  return {
    today: perDay.get(today)!, month, mcpToday, nowHour, hours, yesterdayHours, projects,
    change: yesterdaySoFar ? (todaySoFar - yesterdaySoFar) / yesterdaySoFar : null,
    days: days.map((day) => ({ day, ...perDay.get(day)! })),
    allTime: stats.allTime(),
    lastHour: stats.lastHour(),
  };
}
