import { supabase } from '../supabase.js';
import { store } from '../store.js';
import { esc, fmt, fmtOdds, toast, errMsg, busy, loading, emptyState } from '../ui.js';

export async function renderAdmin(el, isCurrent) {
  if (!store.profile?.is_admin) {
    el.innerHTML = emptyState('Questa pagina è riservata agli admin.');
    return;
  }
  loading(el);

  const [mRes, pRes] = await Promise.all([
    supabase.from('markets')
      .select('id, title, kind, active, sort_order, market_options(id, label, odds, sort_order)')
      .order('sort_order').order('id'),
    supabase.from('profiles').select('id, display_name, is_admin, balance').order('created_at'),
  ]);
  if (!isCurrent()) return;
  if (mRes.error || pRes.error) {
    el.innerHTML = emptyState('Impossibile caricare i dati.');
    toast(errMsg(mRes.error || pRes.error), 'error');
    return;
  }
  const markets = mRes.data;
  markets.forEach((m) => m.market_options.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id));
  const players = pRes.data;
  const reload = () => renderAdmin(el, isCurrent);

  el.innerHTML = `
    <section class="card">
      <h3>Nuovo mercato</h3>
      <form id="new-market" class="stack" novalidate>
        <input name="title" maxlength="120" placeholder="Titolo, es. Risponde entro 5 minuti" required />
        <div class="row">
          <select name="kind">
            <option value="singola">Singola</option>
            <option value="speciale">Speciale</option>
          </select>
          <input name="odds" type="number" inputmode="decimal" step="0.01" min="1.01"
            placeholder="Quota “Sì” (facoltativa)" />
        </div>
        <button class="btn primary block" type="submit">Crea mercato</button>
        <p class="hint">Se indichi la quota viene creata subito l’opzione “Sì” (comodo per le speciali). Le altre opzioni le aggiungi dopo.</p>
      </form>
    </section>

    <h2 class="section-title">Mercati</h2>
    ${markets.length ? markets.map(marketAdminCard).join('') : emptyState('Nessun mercato.')}

    <h2 class="section-title">Giocatori</h2>
    <section class="card">
      <ul class="list">
        ${players.map((p) => `
          <li>
            <span>${esc(p.display_name)} ${p.is_admin ? '<span class="tag">Admin</span>' : ''}
              <small class="hint">${fmt(p.balance)} token</small></span>
            ${p.is_admin ? '' : `<button class="btn small ghost" data-make-admin="${p.id}" data-name="${esc(p.display_name)}">Nomina admin</button>`}
          </li>`).join('')}
      </ul>
    </section>`;

  // ---- Nuovo mercato ----
  const form = el.querySelector('#new-market');
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const title = form.elements.title.value.trim();
    const kind = form.elements.kind.value;
    const oddsRaw = form.elements.odds.value.trim().replace(',', '.');
    const odds = oddsRaw === '' ? null : Number(oddsRaw);
    if (title.length < 2) return toast('Titolo troppo corto', 'error');
    if (odds !== null && !(odds > 1)) return toast('La quota deve essere maggiore di 1', 'error');

    busy(form.querySelector('button'), async () => {
      const maxOrder = Math.max(0, ...markets.map((m) => m.sort_order));
      const { data, error } = await supabase.from('markets')
        .insert({ title, kind, sort_order: maxOrder + 10 }).select('id').single();
      if (error) return toast(errMsg(error), 'error');
      if (odds !== null) {
        const r = await supabase.from('market_options')
          .insert({ market_id: data.id, label: 'Sì', odds, sort_order: 1 });
        if (r.error) toast(errMsg(r.error), 'error');
      }
      toast('Mercato creato');
      await reload();
    });
  };

  // ---- Azioni sui mercati ----
  el.onclick = async (ev) => {
    const btn = ev.target.closest('button[data-act]');
    const adminBtn = ev.target.closest('[data-make-admin]');

    if (adminBtn) {
      if (!confirm(`Nominare ${adminBtn.dataset.name} admin? Potrà gestire quote e nominare altri admin.`)) return;
      return busy(adminBtn, async () => {
        const { error } = await supabase.rpc('set_admin', { p_user_id: adminBtn.dataset.makeAdmin });
        if (error) return toast(errMsg(error), 'error');
        toast(`${adminBtn.dataset.name} ora è admin`);
        await reload();
      });
    }
    if (!btn) return;

    const card = btn.closest('[data-market]');
    const marketId = Number(card.dataset.market);
    const market = markets.find((m) => m.id === marketId);

    await busy(btn, async () => {
      let error;
      switch (btn.dataset.act) {
        case 'toggle':
          ({ error } = await supabase.from('markets').update({ active: !market.active }).eq('id', marketId));
          if (!error) toast(market.active ? 'Mercato sospeso' : 'Mercato riattivato');
          break;

        case 'save-odds': {
          const optId = Number(btn.dataset.opt);
          const input = card.querySelector(`input[data-odds="${optId}"]`);
          const v = Number(input.value.replace(',', '.'));
          if (!(v > 1)) return toast('La quota deve essere maggiore di 1', 'error');
          ({ error } = await supabase.from('market_options').update({ odds: v }).eq('id', optId));
          if (!error) toast('Quota aggiornata (le scommesse già fatte non cambiano)');
          break;
        }

        case 'del-opt': {
          if (!confirm('Eliminare questa opzione? Le scommesse già fatte restano valide.')) return;
          ({ error } = await supabase.from('market_options').delete().eq('id', Number(btn.dataset.opt)));
          if (!error) toast('Opzione eliminata');
          break;
        }

        case 'add-opt': {
          const label = card.querySelector('input[name=new-label]').value.trim();
          const v = Number(card.querySelector('input[name=new-odds]').value.replace(',', '.'));
          if (!label) return toast('Scrivi il nome dell’opzione', 'error');
          if (!(v > 1)) return toast('La quota deve essere maggiore di 1', 'error');
          const maxOrder = Math.max(0, ...market.market_options.map((o) => o.sort_order));
          ({ error } = await supabase.from('market_options')
            .insert({ market_id: marketId, label, odds: v, sort_order: maxOrder + 1 }));
          if (!error) toast('Opzione aggiunta');
          break;
        }

        case 'rename': {
          const title = prompt('Nuovo titolo del mercato', market.title);
          if (title == null || title.trim().length < 2) return;
          ({ error } = await supabase.from('markets').update({ title: title.trim() }).eq('id', marketId));
          if (!error) toast('Titolo aggiornato');
          break;
        }

        case 'kind': {
          const kind = market.kind === 'singola' ? 'speciale' : 'singola';
          ({ error } = await supabase.from('markets').update({ kind }).eq('id', marketId));
          if (!error) toast(`Ora è ${kind}`);
          break;
        }
      }
      if (error) return toast(errMsg(error), 'error');
      await reload();
    });
  };
}

function marketAdminCard(m) {
  return `
    <article class="card market-admin ${m.active ? '' : 'suspended'}" data-market="${m.id}">
      <div class="ma-head">
        <h3>${esc(m.title)}</h3>
        <span class="status ${m.active ? 'open' : 'annullata'}">${m.active ? 'Attivo' : 'Sospeso'}</span>
      </div>
      <div class="ma-tools">
        <button class="btn small ${m.active ? 'lose' : 'win'}" data-act="toggle">${m.active ? 'Sospendi' : 'Riattiva'}</button>
        <button class="btn small ghost" data-act="kind">${m.kind === 'speciale' ? 'Speciale' : 'Singola'} ⇄</button>
        <button class="btn small ghost" data-act="rename">Rinomina</button>
      </div>
      <ul class="opt-edit">
        ${m.market_options.map((o) => `
          <li>
            <span class="opt-name">${esc(o.label)}</span>
            <input type="number" inputmode="decimal" step="0.01" min="1.01" value="${fmtOdds(o.odds).replace(',', '.')}" data-odds="${o.id}" aria-label="Quota ${esc(o.label)}" />
            <button class="btn small primary" data-act="save-odds" data-opt="${o.id}">Salva</button>
            <button class="icon-btn" data-act="del-opt" data-opt="${o.id}" aria-label="Elimina opzione">✕</button>
          </li>`).join('') || '<li class="hint">Nessuna opzione: il mercato non è visibile ai giocatori.</li>'}
      </ul>
      <div class="add-opt">
        <input name="new-label" maxlength="60" placeholder="Nuova opzione" />
        <input name="new-odds" type="number" inputmode="decimal" step="0.01" min="1.01" placeholder="Quota" />
        <button class="btn small" data-act="add-opt">Aggiungi</button>
      </div>
    </article>`;
}
