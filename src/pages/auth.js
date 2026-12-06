import { supabase } from '../supabase.js';
import { toast, errMsg, busy } from '../ui.js';

export function renderAuth(el) {
  let mode = 'login';

  const draw = () => {
    const reg = mode === 'register';
    el.innerHTML = `
      <div class="auth-wrap">
        <div class="brand">🎲<h1>Scommesse tra amici</h1><p>Solo token virtuali, zero soldi veri.</p></div>
        <div class="card">
          <div class="segmented">
            <button type="button" data-mode="login" class="${!reg ? 'on' : ''}">Accedi</button>
            <button type="button" data-mode="register" class="${reg ? 'on' : ''}">Registrati</button>
          </div>
          <form id="auth-form" novalidate>
            ${reg ? `
              <label>Nome (visibile agli altri)
                <input name="name" autocomplete="nickname" maxlength="30" required />
              </label>` : ''}
            <label>Email
              <input name="email" type="email" autocomplete="email" inputmode="email" required />
            </label>
            <label>Password
              <input name="password" type="password" minlength="6"
                autocomplete="${reg ? 'new-password' : 'current-password'}" required />
            </label>
            <button class="btn primary block" type="submit">${reg ? 'Crea account' : 'Entra'}</button>
          </form>
          ${reg ? '<p class="hint">Il primo giocatore che si registra diventa admin. Si parte con 1.000 token.</p>' : ''}
        </div>
      </div>`;

    el.querySelectorAll('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        mode = b.dataset.mode;
        draw();
      }));

    const form = el.querySelector('#auth-form');
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const btn = form.querySelector('button[type=submit]');
      busy(btn, () => (reg ? register(form) : login(form)));
    });
  };

  draw();
}

async function login(form) {
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  if (!email || !password) return toast('Inserisci email e password', 'error');
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) toast(errMsg(error), 'error');
}

async function register(form) {
  const name = form.elements.name.value.trim();
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  if (name.length < 2) return toast('Il nome deve avere almeno 2 caratteri', 'error');
  if (!email) return toast('Inserisci l’email', 'error');
  if (password.length < 6) return toast('La password deve avere almeno 6 caratteri', 'error');

  const { data: free, error: e1 } = await supabase.rpc('is_name_available', { p_name: name });
  if (e1) return toast(errMsg(e1), 'error');
  if (!free) return toast('Questo nome è già usato da un altro giocatore', 'error');

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { display_name: name },
      emailRedirectTo: window.location.origin,
    },
  });
  if (error) return toast(errMsg(error), 'error');
  if (!data.session) {
    toast('Account creato! Controlla l’email per confermarlo, poi accedi.', 'ok');
  }
}
