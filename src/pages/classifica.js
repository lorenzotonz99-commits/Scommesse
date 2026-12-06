import { supabase } from '../supabase.js';
import { store } from '../store.js';
import { esc, fmtDec, fmtPct, fmt, toast, errMsg, loading, emptyState, currentMonth, monthLabel } from '../ui.js';

const MIN_CLOSED = 15;
let selectedMonth = null;

export async function renderClassifica(el, isCurrent) {
  loading(el);
  const now = currentMonth();
  if (!selectedMonth) selectedMonth = now;

  const [monthsRes, boardRes] = await Promise.all([
    supabase.rpc('leaderboard_months'),
    supabase.rpc('leaderboard', { p_month: selectedMonth }),
  ]);
  if (!isCurrent()) return;
  if (monthsRes.error || boardRes.error) {
    el.innerHTML = emptyState('Impossibile caricare la classifica.');
    toast(errMsg(monthsRes.error || boardRes.error), 'error');
    return;
  }

  const months = [...new Set([now, selectedMonth, ...(monthsRes.data || [])])].sort().reverse();
  const rows = boardRes.data || [];
  const uid = store.session.user.id;
  const qualified = rows.filter((r) => r.qualified);
  const others = rows.filter((r) => !r.qualified);

  el.innerHTML = `
    <label class="month-select">Mese
      <select id="month">
        ${months.map((m) => `<option value="${m}" ${m === selectedMonth ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}
      </select>
    </label>

    <h2 class="section-title">In classifica</h2>
    ${qualified.length
      ? `<ol class="board">${qualified.map((r, i) => row(r, i + 1, uid)).join('')}</ol>`
      : emptyState(`Nessuno ha ancora ${MIN_CLOSED} scommesse chiuse in questo mese.`)}

    ${others.length ? `
      <h2 class="section-title">Non ancora qualificati <small>(servono ${MIN_CLOSED} chiuse)</small></h2>
      <ol class="board muted">${others.map((r) => row(r, null, uid)).join('')}</ol>` : ''}

    <details class="card rules">
      <summary>Come si calcolano i punti</summary>
      <ul>
        <li><strong>Punti abilità</strong> per scommessa: vinta = (quota − 1) × 1,0 (singola) o × 1,2 (speciale); persa = −1.</li>
        <li><strong>Status point</strong>: token puntati × 0,25 (singola) o × 1,00 (speciale).</li>
        <li><strong>Livello</strong> dagli status point del mese: 0–249 ×1,00 · 250–624 ×1,10 · 625–1.249 ×1,20 · 1.250+ ×1,30.</li>
        <li><strong>Punti classifica</strong> = abilità × moltiplicatore (solo se l’abilità è positiva).</li>
        <li>Servono almeno ${MIN_CLOSED} scommesse vinte o perse nel mese. Spareggio: % di vinte.</li>
        <li>Conta il mese in cui l’esito viene confermato. Le annullate e le ricariche non contano.</li>
      </ul>
    </details>`;

  el.querySelector('#month').onchange = (ev) => {
    selectedMonth = ev.target.value;
    renderClassifica(el, isCurrent);
  };
}

function level(mult) {
  const m = Number(mult);
  if (m >= 1.3) return 4;
  if (m >= 1.2) return 3;
  if (m >= 1.1) return 2;
  return 1;
}

function row(r, pos, uid) {
  const me = r.user_id === uid;
  const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : pos ?? '';
  return `
    <li class="board-row ${me ? 'me' : ''}">
      <span class="pos">${medal}</span>
      <div class="who">
        <div class="name">${esc(r.display_name)}${me ? ' <small>(tu)</small>' : ''}</div>
        <div class="sub">
          Liv. ${level(r.multiplier)} ×${fmtDec(r.multiplier)} · ${fmt(r.status_points)} SP ·
          ${r.qualified ? `${r.closed_count} chiuse` : `${r.closed_count}/${MIN_CLOSED} chiuse`} ·
          ${fmtPct(r.win_pct)} vinte
        </div>
      </div>
      <div class="pts">
        <strong class="${Number(r.points) < 0 ? 'neg' : ''}">${fmtDec(r.points)}</strong>
        <small>abilità ${fmtDec(r.skill_points)}</small>
      </div>
    </li>`;
}
