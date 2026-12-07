// Schedina: elenco di selezioni, salvato nel browser.
// Ogni selezione diventerà una scommessa singola.

import { currentOdds, isClosed } from './odds.js';

const KEY = 'schedina-v1';
export const MIN_STAKE = 20;

let items = load();
const listeners = new Set();

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
}
function save() {
  localStorage.setItem(KEY, JSON.stringify(items));
  listeners.forEach((fn) => fn(items));
}

export const onSlipChange = (fn) => listeners.add(fn);
export const getSlip = () => items;
export const inSlip = (optionId) => items.some((i) => i.option_id === optionId);

export function toggle(option) {
  if (inSlip(option.option_id)) {
    items = items.filter((i) => i.option_id !== option.option_id);
  } else {
    items = [...items, { stake: MIN_STAKE, note: '', ...option }];
  }
  save();
}

export function update(optionId, patch, { silent = false } = {}) {
  items = items.map((i) => (i.option_id === optionId ? { ...i, ...patch } : i));
  if (silent) localStorage.setItem(KEY, JSON.stringify(items));
  else save();
}

export function remove(optionId) {
  items = items.filter((i) => i.option_id !== optionId);
  save();
}

export function clear() {
  items = [];
  save();
}

/**
 * Allinea la schedina alle quote appena lette dal database.
 * Segna le selezioni con quota cambiata o non più disponibili.
 */
export function syncWithMarkets(markets) {
  const byId = new Map();
  for (const m of markets) {
    for (const o of m.market_options || []) byId.set(o.id, { o, m });
  }
  let changed = false;
  items = items.map((i) => {
    const hit = byId.get(i.option_id);
    if (!hit || !hit.m.active || isClosed(hit.o)) {
      if (!i.unavailable) changed = true;
      return { ...i, unavailable: true };
    }
    const odds = currentOdds(hit.o);
    if (odds !== Number(i.odds) || i.unavailable) {
      changed = true;
      return { ...i, odds, oddsChanged: odds !== Number(i.odds) ? true : i.oddsChanged, unavailable: false };
    }
    return i;
  });
  if (changed) save();
  return changed;
}
