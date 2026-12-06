import './style.css';
import { supabase, isConfigured } from './supabase.js';
import { store, loadProfile, refreshPendingCount, onStoreChange } from './store.js';
import { route, fallback, startRouter, renderRoute, setBeforeEach, currentPath } from './router.js';
import { fmt, toast, errMsg } from './ui.js';
import { clear as clearSlip } from './slip.js';
import { renderAuth } from './pages/auth.js';
import { renderQuote } from './pages/quote.js';
import { renderScommesse } from './pages/scommesse.js';
import { renderClassifica } from './pages/classifica.js';
import { renderProfilo } from './pages/profilo.js';
import { renderAdmin } from './pages/admin.js';

const app = document.getElementById('app');
const tabbar = document.getElementById('tabbar');
const topbar = document.getElementById('topbar');

const TABS = [
  { path: '/quote', label: 'Quote', icon: '🎯' },
  { path: '/scommesse', label: 'Scommesse', icon: '🧾', badge: true },
  { path: '/classifica', label: 'Classifica', icon: '🏆' },
  { path: '/profilo', label: 'Profilo', icon: '👤' },
  { path: '/admin', label: 'Gestisci', icon: '⚙️', admin: true },
];

route('/quote', 'Quote', renderQuote);
route('/scommesse', 'Scommesse', renderScommesse);
route('/classifica', 'Classifica', renderClassifica);
route('/profilo', 'Profilo', renderProfilo);
route('/admin', 'Gestisci quote', renderAdmin);
fallback('/quote');

setBeforeEach((path, title) => {
  document.getElementById('page-title').textContent = title;
  document.body.classList.remove('has-slip');
  renderTabbar(path);
  refreshPendingCount().catch(() => {});
});

function renderTabbar(path = currentPath()) {
  const p = store.profile;
  tabbar.innerHTML = TABS.filter((t) => !t.admin || p?.is_admin)
    .map((t) => {
      const badge = t.badge && store.pendingCount > 0
        ? `<span class="badge">${store.pendingCount}</span>` : '';
      return `<a href="#${t.path}" class="${t.path === path ? 'active' : ''}">
        <span class="ico">${t.icon}${badge}</span><span>${t.label}</span></a>`;
    })
    .join('');
}

onStoreChange(() => {
  const p = store.profile;
  document.getElementById('balance-chip').innerHTML = p
    ? `<strong>${fmt(p.balance)}</strong> <small>token</small>` : '';
  if (!tabbar.hidden) renderTabbar();
});

let started = false;
let lastUserId = null;

async function onSession(session) {
  store.session = session;
  const uid = session?.user?.id || null;

  if (!uid) {
    if (lastUserId) clearSlip(); // la schedina non passa al prossimo utente del telefono
    lastUserId = null;
    store.profile = null;
    topbar.hidden = true;
    tabbar.hidden = true;
    renderAuth(app);
    return;
  }
  if (uid === lastUserId) return; // solo refresh del token
  lastUserId = uid;

  try {
    const profile = await loadProfile();
    if (!profile) {
      app.innerHTML = `<div class="card"><p>Profilo non trovato. Hai eseguito gli script SQL
        in Supabase <em>prima</em> di registrarti?</p>
        <button class="btn" id="out">Esci</button></div>`;
      app.querySelector('#out').onclick = () => supabase.auth.signOut();
      return;
    }
  } catch (e) {
    toast(errMsg(e), 'error');
    return;
  }

  topbar.hidden = false;
  tabbar.hidden = false;
  if (!started) {
    started = true;
    await startRouter();
  } else {
    await renderRoute();
  }
}

if (!isConfigured) {
  app.innerHTML = `<div class="auth-wrap"><div class="card">
    <h2>Configurazione mancante</h2>
    <p>Imposta <code>VITE_SUPABASE_URL</code> e <code>VITE_SUPABASE_ANON_KEY</code>
    nel file <code>.env</code> (in locale) o nelle variabili d’ambiente di Netlify,
    poi riavvia / rifai il deploy.</p></div></div>`;
} else {
  supabase.auth.onAuthStateChange((_event, session) => {
    // Rimanda fuori dal callback per evitare deadlock interni di supabase-js.
    setTimeout(() => onSession(session), 0);
  });
}
