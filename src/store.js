import { supabase } from './supabase.js';

// Stato condiviso: sessione e profilo dell'utente loggato.
export const store = {
  session: null,
  profile: null,
  pendingCount: 0, // esiti proposti da altri che posso confermare
};

const listeners = new Set();
export const onStoreChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn(store));

export async function loadProfile() {
  const uid = store.session?.user?.id;
  if (!uid) {
    store.profile = null;
    emit();
    return null;
  }
  const { data, error } = await supabase
    .from('profiles')
    .select('id, display_name, is_admin, balance')
    .eq('id', uid)
    .maybeSingle();
  if (error) throw error;
  store.profile = data;
  emit();
  return data;
}

export async function refreshPendingCount() {
  const uid = store.session?.user?.id;
  if (!uid) return;
  const pending = (table) => supabase
    .from(table)
    .select('id', { count: 'exact', head: true })
    .eq('status', 'aperta')
    .not('proposed_outcome', 'is', null)
    .neq('proposed_by', uid);
  // singole + selezioni delle multiple
  const [bets, legs] = await Promise.all([pending('bets'), pending('bet_legs')]);
  store.pendingCount = (bets.count || 0) + (legs.count || 0);
  emit();
}

export function setBalance(balance) {
  if (store.profile) {
    store.profile.balance = balance;
    emit();
  }
}
