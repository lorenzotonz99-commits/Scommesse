import { supabase } from '../supabase.js';
import { store, loadProfile, refreshPendingCount } from '../store.js';
import { esc, fmt, fmtOdds, fmtDate, toast, errMsg, busy, loading, emptyState, potentialWin } from '../ui.js';

let tab = null;          // 'confermare' | 'aperte' | 'chiuse'
let onlyMine = true;     // filtro nella sezione "Aperte"

const OUTCOME = { vinta: 'Vinta', persa: 'Persa', annullata: 'Annullata' };

export async function renderScommesse(el, isCurrent) {
  loading(el);
  const uid = store.session.user.id;

  const [profilesRes, openRes, closedRes] = await Promise.all([
    supabase.from('profiles').select('id, display_name'),
    supabase.from('bets').select('*, bet_legs(*)').eq('status', 'aperta').order('created_at', { ascending: false }),
    supabase.from('bets').select('*, bet_legs(*)').neq('status', 'aperta')
      .order('closed_at', { ascending: false }).limit(150),
  ]);
  if (!isCurrent()) return;
  const err = profilesRes.error || openRes.error || closedRes.error;
  if (err) {
    el.innerHTML = emptyState('Impossibile caricare le scommesse.');
    toast(errMsg(err), 'error');
    return;
  }

  const names = new Map(profilesRes.data.map((p) => [p.id, p.display_name]));
  const name = (id) => (id === uid ? 'te' : esc(names.get(id) || '—'));
  const open = openRes.data;
  const closed = closedRes.data;
  [...open, ...closed].forEach((b) => (b.bet_legs || []).sort((x, y) => x.position - y.position || x.id - y.id));
  const legToConfirm = (b) => (b.bet_legs || []).some((l) => l.status === 'aperta' && l.proposed_outcome && l.proposed_by !== uid);
  const toConfirm = open.filter((b) => (b.is_multiple ? legToConfirm(b) : b.proposed_outcome && b.proposed_by !== uid));

  if (!tab) tab = toConfirm.length ? 'confermare' : 'aperte';

  const openShown = onlyMine ? open.filter((b) => b.user_id === uid) : open;
  const closedShown = onlyMine ? closed.filter((b) => b.user_id === uid) : closed;

  let list;
  if (tab === 'confermare') list = toConfirm;
  else if (tab === 'aperte') list = openShown;
  else list = closedShown;

  const emptyText = {
    confermare: 'Nessun esito da confermare.',
    aperte: onlyMine ? 'Non hai scommesse aperte.' : 'Nessuna scommessa aperta.',
    chiuse: onlyMine ? 'Non hai ancora scommesse chiuse.' : 'Nessuna scommessa chiusa.',
  }[tab];

  el.innerHTML = `
    <div class="segmented sticky">
      <button data-tab="confermare" class="${tab === 'confermare' ? 'on' : ''}">
        Da confermare${toConfirm.length ? ` <span class="pill">${toConfirm.length}</span>` : ''}</button>
      <button data-tab="aperte" class="${tab === 'aperte' ? 'on' : ''}">Aperte</button>
      <button data-tab="chiuse" class="${tab === 'chiuse' ? 'on' : ''}">Chiuse</button>
    </div>
    ${tab !== 'confermare' ? `
      <div class="filter-row">
        <button class="chip ${onlyMine ? 'on' : ''}" data-mine="1">Mie</button>
        <button class="chip ${!onlyMine ? 'on' : ''}" data-mine="0">Di tutti</button>
      </div>` : '<p class="hint">Esiti proposti da altri giocatori: controlla e conferma.</p>'}
    <div class="bets">
      ${list.length ? list.map((b) => (b.is_multiple ? multiCard(b, uid, name) : betCard(b, uid, name))).join('') : emptyState(emptyText)}
    </div>`;

  el.onclick = async (ev) => {
    const t = ev.target.closest('[data-tab]');
    if (t) {
      tab = t.dataset.tab;
      return renderScommesse(el, isCurrent);
    }
    const f = ev.target.closest('[data-mine]');
    if (f) {
      onlyMine = f.dataset.mine === '1';
      return renderScommesse(el, isCurrent);
    }
    const a = ev.target.closest('[data-action]');
    if (!a) return;
    const id = Number(a.dataset.id);
    const action = a.dataset.action;

    await busy(a, async () => {
      let res;
      if (action === 'propose-leg') {
        const outcome = a.dataset.outcome;
        if (!confirm(`Proponi "${OUTCOME[outcome]}" per questa selezione? Un altro giocatore dovrà confermarlo.`)) return;
        res = await supabase.rpc('propose_leg_outcome', { p_leg_id: id, p_outcome: outcome });
      } else if (action === 'withdraw-leg') {
        res = await supabase.rpc('withdraw_leg_proposal', { p_leg_id: id });
      } else if (action === 'confirm-leg') {
        if (!confirm('Confermi l’esito di questa selezione? Non si può annullare.')) return;
        res = await supabase.rpc('confirm_leg_outcome', { p_leg_id: id });
      } else if (action === 'propose') {
        const outcome = a.dataset.outcome;
        if (!confirm(`Proponi l’esito "${OUTCOME[outcome]}"? Un altro giocatore dovrà confermarlo.`)) return;
        res = await supabase.rpc('propose_outcome', { p_bet_id: id, p_outcome: outcome });
      } else if (action === 'withdraw') {
        res = await supabase.rpc('withdraw_proposal', { p_bet_id: id });
      } else if (action === 'confirm') {
        if (!confirm('Confermi questo esito? La scommessa verrà chiusa definitivamente.')) return;
        res = await supabase.rpc('confirm_outcome', { p_bet_id: id });
      }
      if (res?.error) {
        toast(errMsg(res.error), 'error');
      } else if (res) {
        const key = action.replace('-leg', '');
        toast({ propose: 'Esito proposto', withdraw: 'Proposta ritirata', confirm: 'Esito confermato' }[key]);
        if (key === 'confirm') await loadProfile(); // il saldo può essere cambiato
      }
      await refreshPendingCount();
      await renderScommesse(el, isCurrent);
    });
  };
}

function betCard(b, uid, name) {
  const mine = b.user_id === uid;
  const special = b.kind === 'speciale' ? '<span class="tag special">Speciale</span>' : '';
  const head = `
    <div class="bet-head">
      <div>
        ${b.character_name ? `<div class="bet-char">${esc(b.character_name)}</div>` : ''}
        <div class="bet-market">${esc(b.market_title)} ${special}</div>
        <div class="bet-opt">${esc(b.option_label)} <span class="odds">@ ${fmtOdds(b.odds)}</span></div>
      </div>
      ${statusBadge(b)}
    </div>
    <div class="bet-meta">
      <span>👤 ${mine ? '<strong>Tu</strong>' : name(b.user_id)}</span>
      <span>Puntata <strong>${fmt(b.stake)}</strong></span>
      ${b.status === 'aperta'
        ? `<span>Vincita <strong>${fmt(potentialWin(b.stake, b.odds))}</strong></span>`
        : `<span>Accredito <strong>${fmt(b.payout ?? 0)}</strong></span>`}
    </div>
    ${b.note ? `<div class="bet-note">📝 ${esc(b.note)}</div>` : ''}
    <div class="bet-date">Giocata ${fmtDate(b.created_at)}${b.closed_at ? ` · chiusa ${fmtDate(b.closed_at)}` : ''}</div>`;

  let actions = '';
  if (b.status === 'aperta') {
    if (b.proposed_outcome) {
      const byMe = b.proposed_by === uid;
      actions = `
        <div class="proposal">
          Esito proposto: <strong>${OUTCOME[b.proposed_outcome]}</strong> da ${byMe ? '<strong>te</strong>' : name(b.proposed_by)}
          <div class="actions">
            ${byMe
              ? `<button class="btn ghost" data-action="withdraw" data-id="${b.id}">Ritira proposta</button>
                 <span class="hint">In attesa che un altro giocatore confermi</span>`
              : `<button class="btn primary" data-action="confirm" data-id="${b.id}">Conferma ${OUTCOME[b.proposed_outcome].toLowerCase()}</button>`}
          </div>
        </div>`;
    } else {
      actions = `
        <div class="actions three">
          <span class="hint">Proponi esito:</span>
          <button class="btn win" data-action="propose" data-outcome="vinta" data-id="${b.id}">Vinta</button>
          <button class="btn lose" data-action="propose" data-outcome="persa" data-id="${b.id}">Persa</button>
          <button class="btn ghost" data-action="propose" data-outcome="annullata" data-id="${b.id}">Annullata</button>
        </div>`;
    }
  } else if (b.confirmed_by) {
    actions = `<div class="hint">Confermata da ${name(b.confirmed_by)}</div>`;
  }

  return `<article class="card bet ${b.status}">${head}${actions}</article>`;
}

function multiCard(b, uid, name) {
  const mine = b.user_id === uid;
  const legs = b.bet_legs || [];
  const special = b.kind === 'speciale' ? '<span class="tag special">Speciale</span>' : '';
  const won = legs.filter((l) => l.status === 'vinta').length;
  const pending = b.status === 'aperta' && legs.some((l) => l.status === 'aperta' && l.proposed_outcome);
  const badge = b.status === 'aperta'
    ? `<span class="status ${pending ? 'pending' : 'open'}">${pending ? 'Da confermare' : 'Aperta'}</span>`
    : `<span class="status ${b.status}">${OUTCOME[b.status]}</span>`;
  return `
    <article class="card bet multi ${b.status}">
      <div class="bet-head">
        <div>
          <div class="bet-market">Multipla · ${legs.length} selezioni ${special}</div>
          <div class="bet-opt">Quota totale <span class="odds">@ ${fmtOdds(b.odds)}</span></div>
        </div>
        ${badge}
      </div>
      <div class="bet-meta">
        <span>👤 ${mine ? '<strong>Tu</strong>' : name(b.user_id)}</span>
        <span>Puntata <strong>${fmt(b.stake)}</strong></span>
        ${b.status === 'aperta'
          ? `<span>Vincita <strong>${fmt(potentialWin(b.stake, b.odds))}</strong></span><span>${won}/${legs.length} vinte</span>`
          : `<span>Accredito <strong>${fmt(b.payout ?? 0)}</strong></span>`}
      </div>
      ${b.note ? `<div class="bet-note">📝 ${esc(b.note)}</div>` : ''}
      <ul class="legs">${legs.map((l) => legRow(l, b, uid, name)).join('')}</ul>
      <div class="bet-date">Giocata ${fmtDate(b.created_at)}${b.closed_at ? ` · chiusa ${fmtDate(b.closed_at)}` : ''}</div>
    </article>`;
}

function legRow(l, b, uid, name) {
  const open = b.status === 'aperta' && l.status === 'aperta';
  const void_ = b.status !== 'aperta' && l.status === 'aperta'; // non più decisiva
  let badge;
  if (l.status !== 'aperta') badge = `<span class="status ${l.status}">${OUTCOME[l.status]}</span>`;
  else if (void_) badge = '<span class="status annullata">—</span>';
  else badge = l.proposed_outcome ? '<span class="status pending">Da confermare</span>' : '<span class="status open">Aperta</span>';

  let actions = '';
  if (open && l.proposed_outcome) {
    const byMe = l.proposed_by === uid;
    actions = `
      <div class="proposal">
        Proposto: <strong>${OUTCOME[l.proposed_outcome]}</strong> da ${byMe ? '<strong>te</strong>' : name(l.proposed_by)}
        <div class="actions">
          ${byMe
            ? `<button class="btn ghost" data-action="withdraw-leg" data-id="${l.id}">Ritira proposta</button>`
            : `<button class="btn primary" data-action="confirm-leg" data-id="${l.id}">Conferma ${OUTCOME[l.proposed_outcome].toLowerCase()}</button>`}
        </div>
      </div>`;
  } else if (open) {
    actions = `
      <div class="actions three">
        <button class="btn win" data-action="propose-leg" data-outcome="vinta" data-id="${l.id}">Vinta</button>
        <button class="btn lose" data-action="propose-leg" data-outcome="persa" data-id="${l.id}">Persa</button>
        <button class="btn ghost" data-action="propose-leg" data-outcome="annullata" data-id="${l.id}">Annullata</button>
      </div>`;
  }
  return `
    <li class="leg ${void_ ? 'void' : ''}">
      <div class="leg-head">
        <div>
          ${l.character_name ? `<div class="bet-char">${esc(l.character_name)}</div>` : ''}
          <div class="leg-market">${esc(l.market_title)} ${l.kind === 'speciale' ? '<span class="tag special">Speciale</span>' : ''}</div>
          <div class="leg-opt">${esc(l.option_label)} <span class="odds">@ ${fmtOdds(l.odds)}</span></div>
        </div>
        ${badge}
      </div>
      ${actions}
    </li>`;
}

function statusBadge(b) {
  if (b.status === 'aperta') {
    return b.proposed_outcome
      ? '<span class="status pending">Da confermare</span>'
      : '<span class="status open">Aperta</span>';
  }
  return `<span class="status ${b.status}">${OUTCOME[b.status]}</span>`;
}
