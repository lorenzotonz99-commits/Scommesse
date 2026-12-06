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
    supabase.from('bets').select('*').eq('status', 'aperta').order('created_at', { ascending: false }),
    supabase.from('bets').select('*').neq('status', 'aperta')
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
  const toConfirm = open.filter((b) => b.proposed_outcome && b.proposed_by !== uid);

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
      ${list.length ? list.map((b) => betCard(b, uid, name)).join('') : emptyState(emptyText)}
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
      if (action === 'propose') {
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
        toast({ propose: 'Esito proposto', withdraw: 'Proposta ritirata', confirm: 'Esito confermato' }[action]);
        if (action === 'confirm') await loadProfile(); // il saldo può essere cambiato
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

function statusBadge(b) {
  if (b.status === 'aperta') {
    return b.proposed_outcome
      ? '<span class="status pending">Da confermare</span>'
      : '<span class="status open">Aperta</span>';
  }
  return `<span class="status ${b.status}">${OUTCOME[b.status]}</span>`;
}
