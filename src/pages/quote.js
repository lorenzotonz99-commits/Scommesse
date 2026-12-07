import { supabase } from '../supabase.js';
import { store, setBalance } from '../store.js';
import * as slip from '../slip.js';
import { currentOdds, isClosed, trend, closingText, linkOptions } from '../odds.js';
import { esc, fmt, fmtOdds, toast, errMsg, busy, loading, emptyState, potentialWin } from '../ui.js';

let slipOpen = false;
const openChars = new Set(); // personaggi aperti (resta mentre navighi)
let liveTimer = null;
let optIndex = new Map(); // option_id → { o, m } con i dati più recenti

const TICK_MS = 15_000; // ricalcolo quote sullo schermo
const REFETCH_EVERY = 2; // ogni 2 tick (30 s) ricarico dal database

/** Mercati attivi con le sole opzioni ancora aperte. */
function visibleMarkets(markets, now = Date.now()) {
  return markets
    .filter((m) => m.active)
    .map((m) => ({ ...m, market_options: m.market_options.filter((o) => !isClosed(o, now)) }))
    .filter((m) => m.market_options.length);
}

/** Cosa c'è sullo schermo (se cambia, si ridisegna la pagina). */
const signature = (characters, visible) =>
  JSON.stringify([
    characters.map((c) => [c.id, c.name]),
    visible.map((m) => [m.id, m.character_id, m.title, m.kind, m.market_options.map((o) => [o.id, o.label])]),
  ]);

export async function renderQuote(el, isCurrent, { silent = false } = {}) {
  clearInterval(liveTimer);
  if (!silent) loading(el);
  const data = await fetchData(silent);
  if (!isCurrent()) return;
  if (!data) {
    if (!silent) el.innerHTML = emptyState('Impossibile caricare le quote.');
    return;
  }
  const { characters, markets } = data;
  indexOptions(markets);

  slip.syncWithMarkets(markets);
  const visible = visibleMarkets(markets);
  const sig = signature(characters, visible);
  // Solo i personaggi con almeno un mercato giocabile.
  const groups = characters
    .map((c) => ({ ...c, markets: visible.filter((m) => m.character_id === c.id) }))
    .filter((c) => c.markets.length);
  if (groups.length === 1) openChars.add(groups[0].id);

  el.innerHTML = `
    <div class="markets">
      ${groups.length ? groups.map(characterBlock).join('') : emptyState('Nessun mercato attivo al momento.')}
    </div>
    <div id="slip" class="slip"></div>`;

  el.querySelector('.markets').addEventListener('click', (ev) => {
    const head = ev.target.closest('[data-char-toggle]');
    if (head) {
      const id = Number(head.dataset.charToggle);
      if (openChars.has(id)) openChars.delete(id);
      else openChars.add(id);
      const block = head.closest('.character');
      block.classList.toggle('open', openChars.has(id));
      head.setAttribute('aria-expanded', openChars.has(id));
      return;
    }
    const b = ev.target.closest('[data-opt]');
    if (!b) return;
    const hit = optIndex.get(Number(b.dataset.opt));
    if (!hit) return;
    const { o, m } = hit;
    if (isClosed(o)) return renderQuote(el, isCurrent, { silent: true });
    const c = characters.find((x) => x.id === m.character_id);
    slip.toggle({
      option_id: o.id,
      market_id: m.id,
      character_name: c?.name || '',
      market_title: m.title,
      option_label: o.label,
      kind: m.kind,
      odds: currentOdds(o),
    });
    b.classList.toggle('selected', slip.inSlip(o.id));
    refreshCount(b.closest('.character'));
    drawSlip(el, isCurrent);
  });

  drawSlip(el, isCurrent);

  // ---- Aggiornamento automatico ----
  let ticks = 0;
  const timer = setInterval(async () => {
    if (!isCurrent() || !el.querySelector('.markets')) return clearInterval(timer);
    ticks += 1;
    if (ticks % REFETCH_EVERY === 0) {
      const fresh = await fetchData(true);
      if (!isCurrent()) return clearInterval(timer);
      if (fresh) {
        indexOptions(fresh.markets);
        if (signature(fresh.characters, visibleMarkets(fresh.markets)) !== sig) {
          clearInterval(timer);
          return renderQuote(el, isCurrent, { silent: true });
        }
      }
    }
    liveTick(el, isCurrent, timer);
  }, TICK_MS);
  liveTimer = timer;
}

function indexOptions(markets) {
  optIndex = new Map();
  markets.forEach((m) => m.market_options.forEach((o) => optIndex.set(o.id, { o, m })));
}

/** Aggiorna quote, frecce e chiusure sullo schermo senza ridisegnare. */
function liveTick(el, isCurrent, timer) {
  const now = Date.now();
  for (const b of el.querySelectorAll('.opt[data-opt]')) {
    const hit = optIndex.get(Number(b.dataset.opt));
    if (!hit) continue;
    if (isClosed(hit.o, now)) {
      // un'opzione si è appena chiusa: ridisegno la pagina
      clearInterval(timer);
      return renderQuote(el, isCurrent, { silent: true });
    }
    b.querySelector('[data-odds-val]').textContent = fmtOdds(currentOdds(hit.o, now));
    b.querySelector('[data-trend]').outerHTML = trendHtml(hit.o, now);
    b.querySelector('[data-close]').outerHTML = closeHtml(hit.o, now);
  }

  // Schedina: quote del momento e selezioni scadute
  let structural = false;
  let numbers = false;
  for (const i of slip.getSlip()) {
    const hit = optIndex.get(i.option_id);
    const unavailable = !hit || !hit.m.active || isClosed(hit.o, now);
    if (unavailable !== Boolean(i.unavailable)) {
      slip.update(i.option_id, { unavailable }, { silent: true });
      structural = true;
      continue;
    }
    if (unavailable) continue;
    const odds = currentOdds(hit.o, now);
    if (odds !== Number(i.odds)) {
      slip.update(i.option_id, { odds, oddsChanged: true }, { silent: true });
      numbers = true;
    }
  }
  if (structural) drawSlip(el, isCurrent);
  else if (numbers) refreshSlipOdds(el);
}

async function fetchData(quiet = false) {
  const [cRes, mRes] = await Promise.all([
    supabase.from('characters').select('id, name').order('created_at').order('id'),
    supabase
      .from('markets')
      .select('id, character_id, title, kind, active, timed, sort_order, market_options(id, label, odds, odds_end, ramp_from, ramp_to, closes_at, slot_from, slot_to, sort_order)')
      .order('sort_order')
      .order('id'),
  ]);
  const error = cRes.error || mRes.error;
  if (error) {
    if (!quiet) toast(errMsg(error), 'error');
    return null;
  }
  mRes.data.forEach((m) => m.market_options.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id));
  linkOptions(mRes.data);
  return { characters: cRes.data, markets: mRes.data };
}

/** Quante selezioni di questo personaggio sono nella schedina. */
function selectedIn(c) {
  return c.markets.reduce((n, m) => n + m.market_options.filter((o) => slip.inSlip(o.id)).length, 0);
}

function refreshCount(block) {
  if (!block) return;
  const n = block.querySelectorAll('.opt.selected').length;
  const pill = block.querySelector('.char-selected');
  pill.textContent = n ? `${n} in schedina` : '';
  pill.hidden = !n;
}

function characterBlock(c) {
  const open = openChars.has(c.id);
  const singole = c.markets.filter((m) => m.kind === 'singola');
  const speciali = c.markets.filter((m) => m.kind === 'speciale');
  const sel = selectedIn(c);
  return `
    <section class="character ${open ? 'open' : ''}">
      <button type="button" class="char-head" data-char-toggle="${c.id}" aria-expanded="${open}">
        <span class="char-avatar">${esc(c.name.charAt(0).toUpperCase())}</span>
        <span class="char-name">${esc(c.name)}</span>
        <span class="char-selected pill" ${sel ? '' : 'hidden'}>${sel ? `${sel} in schedina` : ''}</span>
        <span class="char-count">${c.markets.length} ${c.markets.length === 1 ? 'mercato' : 'mercati'}</span>
        <span class="chev" aria-hidden="true">▾</span>
      </button>
      <div class="char-body">
        ${singole.length ? `<h2 class="section-title">Singole</h2>${singole.map(marketCard).join('')}` : ''}
        ${speciali.length ? `<h2 class="section-title">Speciali</h2>${speciali.map(marketCard).join('')}` : ''}
      </div>
    </section>`;
}

function trendHtml(o, now = Date.now()) {
  const t = trend(o, now);
  if (!t) return '<span data-trend hidden></span>';
  return t === 'up'
    ? '<span data-trend class="trend up" title="La quota sta salendo">▲</span>'
    : '<span data-trend class="trend down" title="La quota sta scendendo">▼</span>';
}

function closeHtml(o, now = Date.now()) {
  const txt = closingText(o, now);
  if (!txt) return '<span data-close hidden></span>';
  const soon = Date.parse(o.closes_at) - now < 10 * 60_000;
  return `<span data-close class="opt-close ${soon ? 'soon' : ''}">⏱ ${esc(txt)}</span>`;
}

function marketCard(m) {
  return `
    <article class="card market">
      <h3>${esc(m.title)} ${m.kind === 'speciale' ? '<span class="tag special">Speciale</span>' : ''}${m.timed ? ' <span class="tag">⏱ a orario</span>' : ''}</h3>
      <div class="options">
        ${m.market_options.map((o) => `
          <button type="button" class="opt ${slip.inSlip(o.id) ? 'selected' : ''}"
            data-market="${m.id}" data-opt="${o.id}">
            <span class="opt-label">${esc(o.label)}</span>
            <span class="opt-odds"><span data-odds-val>${fmtOdds(currentOdds(o))}</span>${trendHtml(o)}</span>
            ${closeHtml(o)}
          </button>`).join('')}
      </div>
    </article>`;
}

/** Multipla attiva? (serve averla scelta e almeno 2 selezioni) */
const isMulti = () => slip.getMulti().mode === 'multipla' && slip.getSlip().length >= 2;
const marketOf = (i) => i.market_id ?? optIndex.get(i.option_id)?.m.id;

/** Aggiorna solo i numeri della schedina (non tocca i campi in cui stai scrivendo). */
function refreshSlipOdds(el) {
  const box = el.querySelector('#slip');
  if (!box || !box.innerHTML) return;
  for (const i of slip.getSlip()) {
    const oddsEl = box.querySelector(`[data-slip-odds="${i.option_id}"]`);
    if (oddsEl) oddsEl.textContent = `@ ${fmtOdds(i.odds)}`;
    const tag = box.querySelector(`[data-changed="${i.option_id}"]`);
    if (tag) tag.hidden = !i.oddsChanged;
    const w = box.querySelector(`[data-win="${i.option_id}"]`);
    if (w) w.textContent = fmt(potentialWin(i.stake, i.odds));
  }
  const t = totals();
  box.querySelector('#slip-win-total').textContent = fmt(t.win);
  for (const id of ['#slip-multi-odds', '#slip-bar-odds']) {
    const mo = box.querySelector(id);
    if (mo) mo.textContent = fmtOdds(t.odds);
  }
}

function totals() {
  const items = slip.getSlip().filter((i) => !i.unavailable);
  if (isMulti()) {
    const stake = parseInt(slip.getMulti().stake, 10) || 0;
    const odds = slip.multiOdds(items);
    return { stake, odds, win: potentialWin(stake, odds), count: items.length };
  }
  const stake = items.reduce((s, i) => s + (parseInt(i.stake, 10) || 0), 0);
  const win = items.reduce((s, i) => s + potentialWin(i.stake, i.odds), 0);
  return { stake, win, count: items.length };
}

/** Selezioni dello stesso mercato (non ammesse nella multipla). */
function duplicateMarkets(items) {
  const seen = new Map();
  const dup = new Set();
  for (const i of items) {
    const k = marketOf(i);
    if (k == null) continue;
    if (seen.has(k)) {
      dup.add(i.option_id);
      dup.add(seen.get(k));
    } else seen.set(k, i.option_id);
  }
  return dup;
}

function drawSlip(el, isCurrent) {
  const box = el.querySelector('#slip');
  if (!box) return;
  const items = slip.getSlip();
  document.body.classList.toggle('has-slip', items.length > 0);
  if (!items.length) {
    box.innerHTML = '';
    box.classList.remove('open');
    slipOpen = false;
    return;
  }
  const multi = isMulti();
  const m = slip.getMulti();
  const t = totals();
  const balance = store.profile?.balance ?? 0;
  const dup = multi ? duplicateMarkets(items.filter((i) => !i.unavailable)) : new Set();

  box.classList.toggle('open', slipOpen);
  box.innerHTML = `
    <button type="button" class="slip-bar" id="slip-toggle">
      <span>🧾 ${multi ? 'Multipla' : 'Schedina'} <span class="pill">${items.length}</span></span>
      <span class="slip-sum">${multi ? `@ <strong id="slip-bar-odds">${fmtOdds(t.odds)}</strong> · ` : ''}Totale <strong id="slip-total">${fmt(t.stake)}</strong> ${slipOpen ? '▾' : '▴'}</span>
    </button>
    <div class="slip-body">
      ${items.length >= 2 ? `
      <div class="segmented slip-mode">
        <button type="button" data-mode="singole" class="${multi ? '' : 'on'}">Singole</button>
        <button type="button" data-mode="multipla" class="${multi ? 'on' : ''}">Multipla</button>
      </div>` : ''}
      ${items.map((i) => `
        <div class="slip-item ${i.unavailable ? 'unavailable' : ''} ${multi ? 'compact' : ''}" data-id="${i.option_id}">
          <div class="slip-head">
            <div>
              <div class="slip-market">${i.character_name ? `<strong>${esc(i.character_name)}</strong> · ` : ''}${esc(i.market_title)}</div>
              <div class="slip-opt">${esc(i.option_label)} <span class="odds" data-slip-odds="${i.option_id}">@ ${fmtOdds(i.odds)}</span>
                <span class="tag warn" data-changed="${i.option_id}" ${i.oddsChanged && !i.unavailable ? '' : 'hidden'}>quota aggiornata</span>
                ${i.unavailable ? '<span class="tag warn">chiusa / non disponibile</span>' : ''}
                ${dup.has(i.option_id) ? '<span class="tag warn">stesso mercato</span>' : ''}
              </div>
            </div>
            <button type="button" class="icon-btn" data-remove="${i.option_id}" aria-label="Rimuovi">✕</button>
          </div>
          ${i.unavailable || multi ? '' : `
          <div class="slip-row">
            <label class="stake">Puntata
              <input type="number" inputmode="numeric" min="${slip.MIN_STAKE}" step="1"
                value="${esc(i.stake)}" data-stake="${i.option_id}" />
            </label>
            <div class="chips">
              ${[20, 50, 100].map((v) => `<button type="button" class="chip" data-quick="${i.option_id}" data-v="${v}">${v}</button>`).join('')}
            </div>
          </div>
          <div class="slip-win">Vincita potenziale: <strong data-win="${i.option_id}">${fmt(potentialWin(i.stake, i.odds))}</strong></div>
          <input class="note" type="text" maxlength="200" placeholder="Nota (facoltativa), es. entro stasera"
            value="${esc(i.note)}" data-note="${i.option_id}" />`}
        </div>`).join('')}
      ${multi ? `
      <div class="slip-item multi-stake">
        <div class="slip-row">
          <label class="stake">Puntata multipla
            <input type="number" inputmode="numeric" min="${slip.MIN_STAKE}" step="1" value="${esc(m.stake)}" data-mstake="1" />
          </label>
          <div class="chips">
            ${[20, 50, 100].map((v) => `<button type="button" class="chip" data-mquick="${v}">${v}</button>`).join('')}
          </div>
        </div>
        <input class="note" type="text" maxlength="200" placeholder="Nota (facoltativa)" value="${esc(m.note)}" data-mnote="1" />
        <p class="hint">Vinci solo se indovini tutte le selezioni. Una selezione annullata vale quota 1.</p>
      </div>` : ''}
      <div class="slip-totals">
        <div>Saldo <strong>${fmt(balance)}</strong></div>
        ${multi ? `<div>Quota totale <strong id="slip-multi-odds">${fmtOdds(t.odds)}</strong></div>` : ''}
        <div>Puntata totale <strong id="slip-total-2">${fmt(t.stake)}</strong></div>
        <div>Vincita potenziale <strong id="slip-win-total">${fmt(t.win)}</strong></div>
      </div>
      <p class="error-text" id="slip-error"></p>
      <div class="slip-actions">
        <button type="button" class="btn ghost" id="slip-clear">Svuota</button>
        <button type="button" class="btn primary" id="slip-submit">${multi ? 'Gioca multipla' : 'Scommetti'}</button>
      </div>
    </div>`;

  const validate = () => {
    const { stake, count, odds } = totals();
    let msg = '';
    if (multi) {
      if (count < 2) msg = 'Servono almeno 2 selezioni disponibili per la multipla.';
      else if (count > slip.MAX_LEGS) msg = `La multipla può avere al massimo ${slip.MAX_LEGS} selezioni.`;
      else if (dup.size) msg = 'Nella multipla puoi mettere una sola selezione per mercato.';
      else if (odds > slip.MAX_TOTAL_ODDS) msg = `La quota totale non può superare ${slip.MAX_TOTAL_ODDS}.`;
      else if (!(stake >= slip.MIN_STAKE)) msg = `La puntata minima è ${slip.MIN_STAKE} token.`;
      else if (stake > balance) msg = 'Saldo insufficiente. Puoi ricaricare dal Profilo.';
    } else {
      const bad = slip.getSlip().some((i) => !i.unavailable && !((parseInt(i.stake, 10) || 0) >= slip.MIN_STAKE));
      if (!count) msg = 'Nessuna selezione disponibile.';
      else if (bad) msg = `La puntata minima è ${slip.MIN_STAKE} token.`;
      else if (stake > balance) msg = 'Saldo insufficiente. Puoi ricaricare dal Profilo.';
    }
    box.querySelector('#slip-error').textContent = msg;
    box.querySelector('#slip-submit').disabled = Boolean(msg);
  };

  const refreshNumbers = (id) => {
    const i = slip.getSlip().find((x) => x.option_id === id);
    const w = box.querySelector(`[data-win="${id}"]`);
    if (i && w) w.textContent = fmt(potentialWin(i.stake, i.odds));
    const tt = totals();
    box.querySelector('#slip-total').textContent = fmt(tt.stake);
    box.querySelector('#slip-total-2').textContent = fmt(tt.stake);
    box.querySelector('#slip-win-total').textContent = fmt(tt.win);
    validate();
  };

  box.querySelector('#slip-toggle').onclick = () => {
    slipOpen = !slipOpen;
    drawSlip(el, isCurrent);
  };
  box.querySelector('#slip-clear').onclick = () => {
    slip.clear();
    el.querySelectorAll('.opt.selected').forEach((b) => b.classList.remove('selected'));
    el.querySelectorAll('.character').forEach(refreshCount);
    drawSlip(el, isCurrent);
  };

  box.oninput = (ev) => {
    const d = ev.target.dataset;
    if (d.stake) {
      slip.update(Number(d.stake), { stake: ev.target.value }, { silent: true });
      refreshNumbers(Number(d.stake));
    } else if (d.note) {
      slip.update(Number(d.note), { note: ev.target.value }, { silent: true });
    } else if (d.mstake) {
      slip.setMulti({ stake: ev.target.value });
      refreshNumbers(null);
    } else if (d.mnote) {
      slip.setMulti({ note: ev.target.value });
    }
  };

  box.onclick = (ev) => {
    const mode = ev.target.closest('[data-mode]');
    if (mode) {
      slip.setMulti({ mode: mode.dataset.mode });
      return drawSlip(el, isCurrent);
    }
    const r = ev.target.closest('[data-remove]');
    if (r) {
      const id = Number(r.dataset.remove);
      slip.remove(id);
      const optBtn = el.querySelector(`.opt[data-opt="${id}"]`);
      optBtn?.classList.remove('selected');
      refreshCount(optBtn?.closest('.character'));
      drawSlip(el, isCurrent);
      return;
    }
    const q = ev.target.closest('[data-quick]');
    if (q) {
      const id = Number(q.dataset.quick);
      slip.update(id, { stake: q.dataset.v }, { silent: true });
      box.querySelector(`[data-stake="${id}"]`).value = q.dataset.v;
      refreshNumbers(id);
      return;
    }
    const mq = ev.target.closest('[data-mquick]');
    if (mq) {
      slip.setMulti({ stake: mq.dataset.mquick });
      box.querySelector('[data-mstake]').value = mq.dataset.mquick;
      refreshNumbers(null);
    }
  };

  const submit = box.querySelector('#slip-submit');
  submit.onclick = () => busy(submit, () => placeBets(el, isCurrent));
  validate();
}

async function placeBets(el, isCurrent) {
  // Quote del momento esatto in cui premi "Scommetti".
  const now = Date.now();
  const multi = isMulti();
  for (const i of slip.getSlip()) {
    const hit = optIndex.get(i.option_id);
    if (!hit || !hit.m.active || isClosed(hit.o, now)) slip.update(i.option_id, { unavailable: true }, { silent: true });
    else slip.update(i.option_id, { odds: currentOdds(hit.o, now) }, { silent: true });
  }
  const items = slip.getSlip().filter((i) => !i.unavailable);
  if (!items.length || (multi && items.length < 2)) {
    toast('Le selezioni della schedina non sono più disponibili', 'error');
    return drawSlip(el, isCurrent);
  }

  const { data, error } = multi
    ? await supabase.rpc('place_multiple', {
      p_legs: items.map((i) => ({ option_id: i.option_id, expected_odds: i.odds })),
      p_stake: parseInt(slip.getMulti().stake, 10),
      p_note: slip.getMulti().note || null,
    })
    : await supabase.rpc('place_bets', {
      p_selections: items.map((i) => ({
        option_id: i.option_id,
        stake: parseInt(i.stake, 10),
        expected_odds: i.odds,
        note: i.note || null,
      })),
    });
  if (error) {
    toast(errMsg(error), 'error');
    // Se la quota è cambiata o un mercato è stato sospeso, ricarico tutto.
    if (/quota|sospeso|non trovata|chiuse/i.test(error.message || '')) await renderQuote(el, isCurrent, { silent: true });
    return;
  }
  setBalance(data);
  // Tolgo dalla schedina solo quelle giocate; restano quelle non disponibili.
  items.forEach((i) => slip.remove(i.option_id));
  if (multi) slip.setMulti({ note: '' });
  slipOpen = false;
  toast(multi ? 'Multipla piazzata!' : items.length === 1 ? 'Scommessa piazzata!' : `${items.length} scommesse piazzate!`);
  await renderQuote(el, isCurrent, { silent: true });
}
