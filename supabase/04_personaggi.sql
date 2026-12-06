-- =====================================================================
-- 04_personaggi.sql — Personaggi (es. SELLA), ognuno con i suoi mercati
-- Eseguire dopo 01, 02 e 03. Si può rieseguire senza problemi.
-- Sui dati esistenti: crea "SELLA" e gli assegna tutti i mercati già presenti.
-- =====================================================================

-- ---------- Tabella personaggi ----------
create table if not exists public.characters (
  id          bigint generated always as identity primary key,
  name        text not null check (char_length(trim(name)) between 1 and 40),
  created_at  timestamptz not null default now()
);
create unique index if not exists characters_name_ci
  on public.characters (lower(trim(name)));

alter table public.characters enable row level security;

drop policy if exists "lettura personaggi" on public.characters;
create policy "lettura personaggi" on public.characters for select to authenticated using (true);

drop policy if exists "admin scrive personaggi" on public.characters;
create policy "admin scrive personaggi" on public.characters for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------- Ogni mercato appartiene a un personaggio ----------
-- Eliminando un personaggio si eliminano i suoi mercati; le scommesse
-- già fatte restano (hanno i dati copiati).
alter table public.markets
  add column if not exists character_id bigint references public.characters(id) on delete cascade;
create index if not exists markets_character on public.markets(character_id);

-- Mercati senza personaggio (quelli creati prima di questo script) → SELLA
do $$
declare
  v_id bigint;
begin
  if exists (select 1 from public.markets where character_id is null) then
    select id into v_id from public.characters where lower(trim(name)) = 'sella';
    if v_id is null then
      insert into public.characters (name) values ('SELLA') returning id into v_id;
    end if;
    update public.markets set character_id = v_id where character_id is null;
  end if;
end;
$$;

alter table public.markets alter column character_id set not null;

-- ---------- Le scommesse ricordano il nome del personaggio ----------
alter table public.bets add column if not exists character_name text;

update public.bets b
   set character_name = c.name
  from public.markets m
  join public.characters c on c.id = m.character_id
 where b.market_id = m.id
   and b.character_name is null;

-- ---------- Piazza le scommesse della schedina ----------
-- p_selections: [{ "option_id": 1, "stake": 50, "expected_odds": 1.20, "note": "..." }, ...]
-- Ogni selezione diventa una scommessa singola. Tutto o niente.
create or replace function public.place_bets(p_selections jsonb)
returns integer   -- nuovo saldo
language plpgsql security definer set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_balance  integer;
  v_total    integer := 0;
  v_sel      jsonb;
  v_stake_n  numeric;
  v_stake    integer;
  v_expected numeric;
  v_note     text;
  v_opt      record;
begin
  if v_uid is null then
    raise exception 'Devi essere loggato';
  end if;
  if p_selections is null or jsonb_typeof(p_selections) <> 'array'
     or jsonb_array_length(p_selections) = 0 then
    raise exception 'La schedina è vuota';
  end if;
  if jsonb_array_length(p_selections) > 30 then
    raise exception 'Massimo 30 selezioni per schedina';
  end if;

  select balance into v_balance from public.profiles where id = v_uid for update;
  if not found then
    raise exception 'Profilo non trovato';
  end if;

  for v_sel in select value from jsonb_array_elements(p_selections) loop
    begin
      v_stake_n  := (v_sel ->> 'stake')::numeric;
      v_expected := (v_sel ->> 'expected_odds')::numeric;
    exception when others then
      raise exception 'Dati della schedina non validi';
    end;

    if v_stake_n is null or v_stake_n <> trunc(v_stake_n) then
      raise exception 'La puntata deve essere un numero intero di token';
    end if;
    v_stake := v_stake_n::integer;
    if v_stake < 20 then
      raise exception 'La puntata minima è 20 token';
    end if;

    select o.id, o.label, o.odds, m.id as market_id, m.title, m.kind, m.active,
           c.name as character_name
      into v_opt
      from public.market_options o
      join public.markets m on m.id = o.market_id
      join public.characters c on c.id = m.character_id
     where o.id = (v_sel ->> 'option_id')::bigint
       for share of o, m;
    if not found then
      raise exception 'Opzione non trovata (forse è stata rimossa)';
    end if;
    if not v_opt.active then
      raise exception 'Il mercato "%" è sospeso', v_opt.title;
    end if;
    if v_expected is null or v_expected <> v_opt.odds then
      raise exception 'La quota di "% – %" è cambiata: ora è %', v_opt.title, v_opt.label, v_opt.odds;
    end if;

    v_total := v_total + v_stake;
    if v_total > v_balance then
      raise exception 'Saldo insufficiente: hai % token, la schedina ne richiede almeno %', v_balance, v_total;
    end if;

    v_note := nullif(left(trim(coalesce(v_sel ->> 'note', '')), 200), '');

    insert into public.bets (user_id, option_id, market_id, character_name, market_title, option_label, kind, odds, stake, note)
    values (v_uid, v_opt.id, v_opt.market_id, v_opt.character_name, v_opt.title, v_opt.label, v_opt.kind, v_opt.odds, v_stake, v_note);
  end loop;

  update public.profiles set balance = balance - v_total
   where id = v_uid
   returning balance into v_balance;
  return v_balance;
end;
$$;

revoke execute on function public.place_bets(jsonb) from public, anon;
grant  execute on function public.place_bets(jsonb) to authenticated;
