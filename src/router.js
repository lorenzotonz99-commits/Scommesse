// Router basato sull'hash (#/quote, #/scommesse, ...): nessuna configurazione
// di redirect necessaria su Netlify.

const routes = new Map();
let notFound = null;
let renderId = 0;
let beforeEach = null;

export function route(path, title, render) {
  routes.set(path, { title, render });
}
export function fallback(path) {
  notFound = path;
}
export function setBeforeEach(fn) {
  beforeEach = fn;
}

export const currentPath = () => (location.hash.replace(/^#/, '') || notFound).split('?')[0];

/** Restituisce una funzione che dice se il render è ancora quello attuale. */
export async function renderRoute() {
  const path = currentPath();
  const r = routes.get(path);
  if (!r) {
    location.hash = notFound;
    return;
  }
  const id = ++renderId;
  const isCurrent = () => id === renderId;
  if (beforeEach) beforeEach(path, r.title);
  const el = document.getElementById('app');
  // Le pagine usano el.onclick/onchange/...: azzero quelli della pagina precedente.
  el.onclick = el.onchange = el.oninput = el.onsubmit = null;
  el.scrollTop = 0;
  window.scrollTo(0, 0);
  await r.render(el, isCurrent);
}

export function startRouter() {
  window.addEventListener('hashchange', renderRoute);
  return renderRoute();
}
