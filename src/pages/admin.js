import { supabase } from '../supabase.js';
import { store } from '../store.js';
import { esc, fmt, fmtOdds, toast, errMsg, busy, loading, emptyState } from '../ui.js';

const openChars = new Set(); // personaggi aperti in questa pagina

export async function renderAdmin(el, isCurrent) {
  if (!store.profile?.is_admin) {
    el.innerHTML = emptyState('Questa pagina è riservata agli admin.');
    return;
  }
  loading(el);

  const [cRes, mRes, pRes] = await Promise.all([
    supabase.from('characters').select('id, name').order('created_at').order('id'),
    supabase.from('markets')
      .select('id, character_id, title, kind, active, sort_order, market_options(id, label, odds, sort_order)')
      .order('sort_order').order('id'),
    supabase.from('profiles').select('id, display_name, is_admin, balance').order('created_at'),
  ]);
  if (!isCurrent()) return;
  const loadErr = cRes.error || mRes.error || pRes.error;
  if (loadErr) {
    el.innerHTML = emptyState('Impossibile caricare i dati.');
    toast(errMsg(loadErr), 'error');
    return;
  }
  const characters = cRes.data;
  const markets = mRes.data;
  markets.forEach((m) => m.market_options.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id));
  const players = pRes.data;
  const reload = () => renderAdmin(el, isCurrent);
  if (characters.length === 1) openChars.add(characters[0].id);

  el.innerHTML = `
    <section class="card">
      <h3>Nuovo personaggio</h3>
      <form id="new-character" class="inline-form" novalidate>
        <input name="charname" maxlength="40" placeholder="Nome, es. SELLA" required />
        <button class="btn primary" type="submit">Crea</button>
      </form>
      <p class="hint">Il personaggio nasce senza mercati: aprilo qui sotto per aggiungerli.</p>
    </section>

    <h2 class="section-title">Personaggi</h2>
    ${characters.length
      ? characters.map((c) => characterAdminBlock(c, markets.filter((m) => m.character_id === c.id))).join('')
      : emptyState('Nessun personaggio. Creane uno qui sopra.')}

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

  // ---- Form: nuovo personaggio e nuovo mercato (dentro ogni personaggio) ----
  el.onsubmit = (ev) => {
    ev.preventDefault();
    const form = ev.target;
    const submitBtn = form.querySelector('button[type=submit]');

    if (form.id === 'new-character') {
      const name = form.elements.charname.value.trim();
      if (!name) return toast('Scrivi il nome del personaggio', 'error');
      if (characters.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) {
        return toast('Esiste già un personaggio con questo nome', 'error');
      }
      return busy(submitBtn, async () => {
        const { data, error } = await supabase.from('characters').insert({ name }).select('id').single();
        if (error) return toast(errMsg(error), 'error');
        openChars.add(data.id);
        toast(`${name} creato`);
        await reload();
      });
    }

    if (form.dataset.newMarket) {
      const characterId = Number(form.dataset.newMarket);
      const title = form.elements.title.value.trim();
      const kind = form.elements.kind.value;
      const oddsRaw = form.elements.odds.value.trim().replace(',', '.');
      const odds = oddsRaw === '' ? null : Number(oddsRaw);
      if (title.length < 2) return toast('Titolo troppo corto', 'error');
      if (odds !== null && !(odds > 1)) return toast('La quota deve essere maggiore di 1', 'error');

      return busy(submitBtn, async () => {
        const maxOrder = Math.max(0, ...markets.map((m) => m.sort_order));
        const { data, error } = await supabase.from('markets')
          .insert({ character_id: characterId, title, kind, sort_order: maxOrder + 10 }).select('id').single();
        if (error) return toast(errMsg(error), 'error');
        if (odds !== null) {
          const r = await supabase.from('market_options')
            .insert({ market_id: data.id, label: 'Sì', odds, sort_order: 1 });
          if (r.error) toast(errMsg(r.error), 'error');
        }
        toast('Mercato creato');
        await reload();
      });
    }
  };

  // ---- Clic: personaggi, mercati, giocatori ----
  el.onclick = async (ev) => {
    const toggle = ev.target.closest('[data-char-toggle]');
    if (toggle) {
      const id = Number(toggle.dataset.charToggle);
      if (openChars.has(id)) openChars.delete(id);
      else openChars.add(id);
      toggle.closest('.character').classList.toggle('open', openChars.has(id));
      toggle.setAttribute('aria-expanded', openChars.has(id));
      return;
    }

    const charBtn = ev.target.closest('[data-char-act]');
    if (charBtn) {
      const c = characters.find((x) => x.id === Number(charBtn.dataset.char));
      const nMarkets = markets.filter((m) => m.character_id === c.id).length;
      if (charBtn.dataset.charAct === 'rename') {
        const name = prompt('Nuovo nome del personaggio', c.name);
        if (name == null || !name.trim() || name.trim() === c.name) return;
        return busy(charBtn, async () => {
          const { error } = await supabase.from('characters').update({ name: name.trim() }).eq('id', c.id);
          if (error) return toast(/duplicate|unique/i.test(error.message) ? 'Nome già usato' : errMsg(error), 'error');
          toast('Nome aggiornato');
          await reload();
        });
      }
      if (charBtn.dataset.charAct === 'delete') {
        const msg = nMarkets
          ? `Eliminare ${c.name} e i suoi ${nMarkets} mercati? Le scommesse già fatte restano. Non si può annullare.`
          : `Eliminare ${c.name}?`;
        if (!confirm(msg)) return;
        return busy(charBtn, async () => {
          const { error } = await supabase.from('characters').delete().eq('id', c.id);
          if (error) return toast(errMsg(error), 'error');
          openChars.delete(c.id);
          toast(`${c.name} eliminato`);
          await reload();
        });
      }
      return;
    }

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

function characterAdminBlock(c, list) {
  const open = openChars.has(c.id);
  const active = list.filter((m) => m.active).length;
  return `
    <section class="character ${open ? 'open' : ''}">
      <button type="button" class="char-head" data-char-toggle="${c.id}" aria-expanded="${open}">
        <span class="char-avatar">${esc(c.name.charAt(0).toUpperCase())}</span>
        <span class="char-name">${esc(c.name)}</span>
        <span class="char-count">${list.length} ${list.length === 1 ? 'mercato' : 'mercati'}${list.length && active < list.length ? ` · ${list.length - active} sospesi` : ''}</span>
        <span class="chev" aria-hidden="true">▾</span>
      </button>
      <div class="char-body">
        <div class="ma-tools">
          <button class="btn small ghost" data-char-act="rename" data-char="${c.id}">Rinomina</button>
          <button class="btn small lose" data-char-act="delete" data-char="${c.id}">Elimina personaggio</button>
        </div>
        <section class="card">
          <h3>Nuovo mercato per ${esc(c.name)}</h3>
          <form class="stack" data-new-market="${c.id}" novalidate>
            <input name="title" maxlength="120" placeholder="Titolo, es. Risponde entro 5 minuti" required />
            <div class="row">
              <select name="kind">
                <option value="singola">Singola</option>
                <option value="speciale">Speciale</option>
              </select>
              <input name="odds" type="number" inputmode="decimal" step="0.01" min="1.01"
                placeholder="Quota “Sì” (facolt.)" />
            </div>
            <button class="btn primary block" type="submit">Crea mercato</button>
            <p class="hint">Se indichi la quota viene creata subito l’opzione “Sì” (comodo per le speciali). Le altre opzioni le aggiungi dopo.</p>
          </form>
        </section>
        ${list.length ? list.map(marketAdminCard).join('') : '<p class="hint">Ancora nessun mercato.</p>'}
      </div>
    </section>`;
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
