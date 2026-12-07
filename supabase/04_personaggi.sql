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
-- La funzione place_bets si trova in 05_quote_live.sql (personaggio + quote live).
