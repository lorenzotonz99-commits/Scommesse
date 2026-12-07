// Quote live: stessa formula di public.option_odds (supabase/05_quote_live.sql).
// Calcolo in centesimi interi al minuto, così sito e database danno gli
// stessi identici numeri.

const MIN = 60_000;

export const isLive = (o) => o.odds_end != null && Boolean(o.ramp_from) && Boolean(o.ramp_to);

/**
 * Collega ogni opzione al suo mercato (serve ai mercati a orario, dove la
 * quota dipende anche dalle altre fasce). Da chiamare dopo ogni lettura.
 */
export function linkOptions(markets) {
  for (const m of markets) {
    for (const o of m.market_options || []) Object.defineProperty(o, '_m', { value: m, configurable: true });
  }
  return markets;
}

const minuteOf = (iso) => Math.floor(Date.parse(iso) / MIN);

/** Mercato a orario: stessa formula di public.timed_odds (06_mercati_orario.sql). */
function timedOdds(o, m, now) {
  const t = Math.floor(now / MIN);
  const opts = [...m.market_options].sort((a, b) => a.id - b.id);
  let tot = 0;
  let sum = 0;
  let mine = 0;
  for (const x of opts) {
    const p = 1 / Number(x.odds);
    let rem;
    if (!x.slot_from || !x.slot_to) rem = 1;
    else {
      const f = minuteOf(x.slot_from);
      const tt = minuteOf(x.slot_to);
      if (t <= f) rem = 1;
      else if (t >= tt) rem = 0;
      else rem = (tt - t) / (tt - f);
    }
    tot += p;
    sum += p * rem;
    if (x.id === o.id) mine = p * rem;
  }
  if (!(mine > 0)) return 50;
  let v = sum / (mine * tot);
  v = Math.min(Math.max(v, 1.05), 50);
  return Math.floor(v * 100 + 0.5) / 100;
}

/** Quota dell'opzione nell'istante `now` (ms). */
export function currentOdds(o, now = Date.now()) {
  if (o._m?.timed) return timedOdds(o, o._m, now);
  const start = Number(o.odds);
  if (!isLive(o)) return start;
  const t = Math.floor(now / MIN);
  const f = Math.floor(Date.parse(o.ramp_from) / MIN);
  const tt = Math.floor(Date.parse(o.ramp_to) / MIN);
  if (t <= f) return start;
  if (t >= tt) return Number(o.odds_end);
  const s = Math.round(start * 100);
  const e = Math.round(Number(o.odds_end) * 100);
  const tot = tt - f;
  const m = t - f;
  const n = s * tot + (e - s) * m; // sempre positivo
  return Math.floor((2 * n + tot) / (2 * tot)) / 100; // arrotondamento come Postgres
}

export const isClosed = (o, now = Date.now()) => Boolean(o.closes_at) && now >= Date.parse(o.closes_at);

/** 'up' | 'down' | null: se la quota sta ancora cambiando, in che direzione. */
export function trend(o, now = Date.now()) {
  if (o._m?.timed) {
    const a = currentOdds(o, now);
    const b = currentOdds(o, now + MIN);
    return b > a ? 'up' : b < a ? 'down' : null;
  }
  if (!isLive(o)) return null;
  if (now >= Date.parse(o.ramp_to)) return null;
  const end = Number(o.odds_end);
  const start = Number(o.odds);
  if (end === start) return null;
  return end > start ? 'up' : 'down';
}

const hm = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
export const fmtTime = (iso) => hm.format(new Date(iso));

/** Testo della chiusura: "chiude tra 12 min", "chiude alle 11:05", null. */
export function closingText(o, now = Date.now()) {
  if (!o.closes_at) return null;
  const ms = Date.parse(o.closes_at) - now;
  if (ms <= 0) return 'chiusa';
  if (ms < 60 * MIN) return `chiude tra ${Math.max(1, Math.ceil(ms / MIN))} min`;
  return `chiude alle ${fmtTime(o.closes_at)}`;
}
