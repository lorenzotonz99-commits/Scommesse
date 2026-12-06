-- =====================================================================
-- 01_schema.sql — Tabelle, vincoli e sicurezza (RLS)
-- Eseguire per primo nello SQL Editor di Supabase.
-- =====================================================================

-- ---------- Giocatori ----------
create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  display_name  text not null check (char_length(trim(display_name)) between 2 and 30),
  is_admin      boolean not null default false,
  balance       integer not null default 1000 check (balance >= 0),
  created_at    timestamptz not null default now()
);
create unique index if not exists profiles_display_name_ci
  on public.profiles (lower(trim(display_name)));

-- ---------- Mercati e opzioni ----------
create table if not exists public.markets (
  id          bigint generated always as identity primary key,
  title       text not null check (char_length(trim(title)) between 2 and 120),
  kind        text not null check (kind in ('singola', 'speciale')),
  active      boolean not null default true,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.market_options (
  id          bigint generated always as identity primary key,
  market_id   bigint not null references public.markets(id) on delete cascade,
  label       text not null check (char_length(trim(label)) between 1 and 60),
  odds        numeric(6,2) not null check (odds > 1 and odds <= 1000),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists market_options_market on public.market_options(market_id);

-- ---------- Scommesse ----------
-- Titolo, opzione, tipo e quota vengono copiati al momento della giocata:
-- se l'admin cambia la quota, le scommesse già fatte non cambiano.
create table if not exists public.bets (
  id                bigint generated always as identity primary key,
  user_id           uuid not null references public.profiles(id) on delete cascade,
  option_id         bigint references public.market_options(id) on delete set null,
  market_id         bigint references public.markets(id) on delete set null,
  market_title      text not null,
  option_label      text not null,
  kind              text not null check (kind in ('singola', 'speciale')),
  odds              numeric(6,2) not null check (odds > 1),
  stake             integer not null check (stake >= 20),
  payout            integer,
  status            text not null default 'aperta'
                    check (status in ('aperta', 'vinta', 'persa', 'annullata')),
  note              text check (note is null or char_length(note) <= 200),
  proposed_outcome  text check (proposed_outcome in ('vinta', 'persa', 'annullata')),
  proposed_by       uuid references public.profiles(id) on delete set null,
  proposed_at       timestamptz,
  confirmed_by      uuid references public.profiles(id) on delete set null,
  closed_at         timestamptz,
  created_at        timestamptz not null default now()
);
create index if not exists bets_user on public.bets(user_id);
create index if not exists bets_status on public.bets(status);
create index if not exists bets_closed_at on public.bets(closed_at);

-- ---------- Ricariche ----------
create table if not exists public.topups (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  tokens      integer not null check (tokens > 0 and tokens <= 100000),
  euro        numeric(8,2) check (euro is null or euro >= 0),
  created_at  timestamptz not null default now()
);
create index if not exists topups_user on public.topups(user_id);

-- ---------- Helper: l'utente corrente è admin? ----------
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

-- ---------- Row Level Security ----------
alter table public.profiles       enable row level security;
alter table public.markets        enable row level security;
alter table public.market_options enable row level security;
alter table public.bets           enable row level security;
alter table public.topups         enable row level security;

-- Lettura: tutti i giocatori loggati vedono tutto (serve per confermare
-- gli esiti degli altri e per la classifica).
drop policy if exists "lettura profili" on public.profiles;
create policy "lettura profili" on public.profiles for select to authenticated using (true);

drop policy if exists "lettura mercati" on public.markets;
create policy "lettura mercati" on public.markets for select to authenticated using (true);

drop policy if exists "lettura opzioni" on public.market_options;
create policy "lettura opzioni" on public.market_options for select to authenticated using (true);

drop policy if exists "lettura scommesse" on public.bets;
create policy "lettura scommesse" on public.bets for select to authenticated using (true);

drop policy if exists "lettura ricariche" on public.topups;
create policy "lettura ricariche" on public.topups for select to authenticated using (user_id = auth.uid());

-- Scrittura mercati/opzioni: solo admin.
drop policy if exists "admin scrive mercati" on public.markets;
create policy "admin scrive mercati" on public.markets for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admin scrive opzioni" on public.market_options;
create policy "admin scrive opzioni" on public.market_options for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- profiles, bets, topups: NESSUNA policy di scrittura.
-- Si modificano solo tramite le funzioni in 02_functions.sql, che
-- controllano saldo, puntata minima, quote e regole sugli esiti.
