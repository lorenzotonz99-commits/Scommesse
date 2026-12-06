// Piccoli helper condivisi tra le pagine.

const nf = new Intl.NumberFormat('it-IT');
const nf2 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf1 = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
const df = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome',
});

export const fmt = (n) => nf.format(Number(n) || 0);
export const fmtOdds = (n) => nf2.format(Number(n) || 0);
export const fmtDec = (n) => nf2.format(Number(n) || 0);
export const fmtPct = (n) => nf1.format(Number(n) || 0) + '%';
export const fmtDate = (d) => (d ? df.format(new Date(d)) : '');
export const fmtEuro = (n) =>
  new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(Number(n) || 0);

/** Vincita potenziale: stessa regola del database (arrotondamento). */
export const potentialWin = (stake, odds) => Math.round((Number(stake) || 0) * Number(odds));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let toastTimer;
export function toast(msg, type = 'ok') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), type === 'error' ? 4500 : 2500);
}

/** Messaggio leggibile da un errore Supabase/Postgres. */
export function errMsg(error) {
  if (!error) return 'Errore sconosciuto';
  const m = error.message || String(error);
  if (/Invalid login credentials/i.test(m)) return 'Email o password errate';
  if (/Email not confirmed/i.test(m)) return 'Devi prima confermare l’email (controlla la posta)';
  if (/User already registered/i.test(m)) return 'Esiste già un account con questa email';
  if (/Password should be at least/i.test(m)) return 'La password deve avere almeno 6 caratteri';
  if (/Database error saving new user/i.test(m)) return 'Registrazione non riuscita: prova con un altro nome';
  if (/row-level security/i.test(m)) return 'Operazione non permessa';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Connessione assente, riprova';
  return m;
}

export function loading(el) {
  el.innerHTML = '<div class="loading"><span class="spinner"></span></div>';
}

export function emptyState(text) {
  return `<p class="empty">${esc(text)}</p>`;
}

/** Disabilita un bottone mentre una promessa è in corso. */
export async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add('busy');
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.classList.remove('busy');
  }
}

/** Mese corrente (ora italiana) come 'YYYY-MM-01'. */
export function currentMonth() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  return `${y}-${m}-01`;
}

export function monthLabel(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  const s = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, 1)));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
