import { supabase } from '../supabase.js';
import { store, setBalance } from '../store.js';
import { esc, fmt, fmtEuro, fmtDate, toast, errMsg, busy, loading } from '../ui.js';

export async function renderProfilo(el, isCurrent) {
  loading(el);
  const uid = store.session.user.id;

  const [topRes, openRes] = await Promise.all([
    supabase.from('topups').select('*').eq('user_id', uid).order('created_at', { ascending: false }),
    supabase.from('bets').select('stake').eq('user_id', uid).eq('status', 'aperta'),
  ]);
  if (!isCurrent()) return;
  if (topRes.error) toast(errMsg(topRes.error), 'error');

  const p = store.profile;
  const topups = topRes.data || [];
  const inPlay = (openRes.data || []).reduce((s, b) => s + b.stake, 0);
  const totTokens = topups.reduce((s, t) => s + t.tokens, 0);
  const totEuro = topups.reduce((s, t) => s + (Number(t.euro) || 0), 0);

  el.innerHTML = `
    <section class="card profile">
      <div class="avatar">${esc(p.display_name.charAt(0).toUpperCase())}</div>
      <div>
        <h2>${esc(p.display_name)} ${p.is_admin ? '<span class="tag">Admin</span>' : ''}</h2>
        <div class="hint">${esc(store.session.user.email)}</div>
      </div>
    </section>

    <section class="card stats">
      <div><small>Saldo</small><strong>${fmt(p.balance)}</strong></div>
      <div><small>In gioco</small><strong>${fmt(inPlay)}</strong></div>
    </section>

    <section class="card">
      <h3>Ricarica token</h3>
      <form id="topup" class="topup" novalidate>
        <label>Token
          <input name="tokens" type="number" inputmode="numeric" min="1" max="100000" step="1" required placeholder="es. 500" />
        </label>
        <label>Euro <small>(facoltativo, promemoria)</small>
          <input name="euro" type="number" inputmode="decimal" min="0" step="0.01" placeholder="es. 5" />
        </label>
        <button class="btn primary block" type="submit">Aggiungi token</button>
      </form>
      <p class="hint">Le ricariche non danno punti in classifica.</p>
    </section>

    <section class="card">
      <h3>Storico ricariche</h3>
      ${topups.length ? `
        <p class="hint">Totale: <strong>${fmt(totTokens)}</strong> token${totEuro ? ` · ${fmtEuro(totEuro)}` : ''}</p>
        <ul class="list">
          ${topups.map((t) => `
            <li><span>${fmtDate(t.created_at)}</span>
              <span><strong>+${fmt(t.tokens)}</strong>${t.euro != null ? ` · ${fmtEuro(t.euro)}` : ''}</span></li>`).join('')}
        </ul>` : '<p class="hint">Nessuna ricarica.</p>'}
    </section>

    <button class="btn ghost block" id="logout">Esci</button>`;

  const form = el.querySelector('#topup');
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const tokens = parseInt(form.elements.tokens.value, 10);
    const euroRaw = form.elements.euro.value.trim().replace(',', '.');
    const euro = euroRaw === '' ? null : Number(euroRaw);
    if (!(tokens >= 1 && tokens <= 100000)) return toast('Inserisci un numero di token tra 1 e 100.000', 'error');
    if (euro !== null && !(euro >= 0)) return toast('Importo in euro non valido', 'error');

    busy(form.querySelector('button'), async () => {
      const { data, error } = await supabase.rpc('add_topup', { p_tokens: tokens, p_euro: euro });
      if (error) return toast(errMsg(error), 'error');
      setBalance(data);
      toast(`+${fmt(tokens)} token aggiunti`);
      await renderProfilo(el, isCurrent);
    });
  };

  el.querySelector('#logout').onclick = async () => {
    await supabase.auth.signOut();
  };
}
