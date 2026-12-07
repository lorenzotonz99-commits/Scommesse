-- =====================================================================
-- 07_multiple.sql — Scommesse multiple
-- Eseguire dopo 01–06. Si può rieseguire senza problemi.
--
-- Una multipla è una riga di "bets" (is_multiple = true) con le sue
-- selezioni in "bet_legs". Regole:
--   * da 2 a 10 selezioni, una sola per mercato, quota totale max 500;
--   * quota totale = prodotto delle quote, arrotondato a 2 decimali;
--   * ogni selezione si chiude con proposta + conferma, come le singole;
--   * una selezione persa → multipla persa;
--   * tutte chiuse senza perse → vinta, con quota = prodotto delle
--     selezioni vinte (le annullate valgono 1); tutte annullate → rimborso;
--   * in classifica conta come una sola scommessa, speciale se contiene
--     almeno una speciale.
-- =====================================================================

alter table public.bets add column if not exists is_multiple boolean not null default false;

create table if not exists public.bet_legs (
  id                bigint generated always as identity primary key,
  bet_id            bigint not null references public.bets(id) on delete cascade,
  position          integer not null default 0,
  option_id         bigint references public.market_options(id) on delete set null,
  market_id         bigint references public.markets(id) on delete set null,
  character_name    text,
  market_title      text not null,
  option_label      text not null,
  kind              text not null check (kind in ('singola', 'speciale')),
  odds              numeric(6,2) not null check (odds > 1),
  status            text not null default 'aperta'
                    check (status in ('aperta', 'vinta', 'persa', 'annullata')),
  proposed_outcome  text check (proposed_outcome in ('vinta', 'persa', 'annullata')),
  proposed_by       uuid references public.profiles(id) on delete set null,
  proposed_at       timestamptz,
  confirmed_by      uuid references public.profiles(id) on delete set null,
  closed_at         timestamptz
);
create index if not exists bet_legs_bet on public.bet_legs(bet_id);
create index if not exists bet_legs_pending on public.bet_legs(status) where proposed_outcome is not null;

alter table public.bet_legs enable row level security;
drop policy if exists "lettura selezioni" on public.bet_legs;
create policy "lettura selezioni" on public.bet_legs for select to authenticated using (true);
-- nessuna policy di scrittura: si passa solo dalle funzioni qui sotto

-- Le multiple non si chiudono "in blocco": si chiude ogni selezione.
create or replace function public.bets_block_multiple_proposal()
returns trigger
language plpgsql
as $$
begin
  if new.is_multiple and new.proposed_outcome is not null then
    raise exception 'Nelle multiple si propone l''esito di ogni singola selezione';
  end if;
  return new;
end;
$$;

drop trigger if exists bets_block_multiple_proposal on public.bets;
create trigger bets_block_multiple_proposal
  before update of proposed_outcome on public.bets
  for each row execute function public.bets_block_multiple_proposal();

-- ---------- Piazza una multipla ----------
-- p_legs: [{ "option_id": 1, "expected_odds": 1.80 }, ...]
create or replace function public.place_multiple(p_legs jsonb, p_stake numeric, p_note text default null)
returns integer   -- nuovo saldo
language plpgsql security definer set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_balance  integer;
  v_stake    integer;
  v_leg      jsonb;
  v_expected numeric;
  v_opt      record;
  v_ok       boolean;
  v_total    numeric := 1;
  v_kind     text := 'singola';
  v_markets  bigint[] := '{}';
  v_bet_id   bigint;
  v_pos      integer := 0;
  v_n        integer;
begin
  if v_uid is null then
    raise exception 'Devi essere loggato';
  end if;
  if p_legs is null or jsonb_typeof(p_legs) <> 'array' then
    raise exception 'La multipla è vuota';
  end if;
  v_n := jsonb_array_length(p_legs);
  if v_n < 2 then
    raise exception 'Una multipla deve avere almeno 2 selezioni';
  end if;
  if v_n > 10 then
    raise exception 'Una multipla può avere al massimo 10 selezioni';
  end if;
  if p_stake is null or p_stake <> trunc(p_stake) then
    raise exception 'La puntata deve essere un numero intero di token';
  end if;
  v_stake := p_stake::integer;
  if v_stake < 20 then
    raise exception 'La puntata minima è 20 token';
  end if;

  select balance into v_balance from public.profiles where id = v_uid for update;
  if not found then
    raise exception 'Profilo non trovato';
  end if;
  if v_stake > v_balance then
    raise exception 'Saldo insufficiente: hai % token, la multipla ne richiede %', v_balance, v_stake;
  end if;

  -- la riga della multipla (la quota totale si aggiorna alla fine)
  insert into public.bets (user_id, market_title, option_label, kind, odds, stake, note, is_multiple)
  values (v_uid, 'Multipla', v_n || ' selezioni', 'singola', 1.01, v_stake,
          nullif(left(trim(coalesce(p_note, '')), 200), ''), true)
  returning id into v_bet_id;

  for v_leg in select value from jsonb_array_elements(p_legs) loop
    v_pos := v_pos + 1;
    begin
      v_expected := (v_leg ->> 'expected_odds')::numeric;
    exception when others then
      raise exception 'Dati della multipla non validi';
    end;

    select o.id, o.label, o.closes_at,
           public.current_option_odds(o, now())                       as odds_now,
           public.current_option_odds(o, now() - interval '1 minute') as odds_prev,
           m.id as market_id, m.title, m.kind, m.active, m.timed,
           c.name as character_name
      into v_opt
      from public.market_options o
      join public.markets m on m.id = o.market_id
      join public.characters c on c.id = m.character_id
     where o.id = (v_leg ->> 'option_id')::bigint
       for share of o, m;
    if not found then
      raise exception 'Opzione non trovata (forse è stata rimossa)';
    end if;
    if not v_opt.active then
      raise exception 'Il mercato "%" è sospeso', v_opt.title;
    end if;
    if v_opt.closes_at is not null and now() >= v_opt.closes_at then
      raise exception 'Le scommesse su "% – %" sono chiuse', v_opt.title, v_opt.label;
    end if;
    if v_opt.market_id = any(v_markets) then
      raise exception 'Nella multipla c''è più di una selezione del mercato "%"', v_opt.title;
    end if;
    v_markets := v_markets || v_opt.market_id;
    if v_opt.timed then
      v_ok := v_expected is not null
              and (abs(v_expected - v_opt.odds_now) <= 0.01 or abs(v_expected - v_opt.odds_prev) <= 0.01);
    else
      v_ok := v_expected is not null and v_expected in (v_opt.odds_now, v_opt.odds_prev);
    end if;
    if not v_ok then
      raise exception 'La quota di "% – %" è cambiata: ora è %', v_opt.title, v_opt.label, v_opt.odds_now;
    end if;

    v_total := v_total * v_expected;
    if v_opt.kind = 'speciale' then
      v_kind := 'speciale';
    end if;

    insert into public.bet_legs (bet_id, position, option_id, market_id, character_name, market_title, option_label, kind, odds)
    values (v_bet_id, v_pos, v_opt.id, v_opt.market_id, v_opt.character_name, v_opt.title, v_opt.label, v_opt.kind, v_expected);
  end loop;

  v_total := round(v_total, 2);
  if v_total > 500 then
    raise exception 'La quota totale della multipla (%) supera il massimo di 500', v_total;
  end if;
  update public.bets set odds = v_total, kind = v_kind where id = v_bet_id;

  update public.profiles set balance = balance - v_stake
   where id = v_uid
   returning balance into v_balance;
  return v_balance;
end;
$$;

-- ---------- Proponi l'esito di una selezione ----------
create or replace function public.propose_leg_outcome(p_leg_id bigint, p_outcome text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Devi essere loggato';
  end if;
  if p_outcome not in ('vinta', 'persa', 'annullata') then
    raise exception 'Esito non valido';
  end if;
  update public.bet_legs l
     set proposed_outcome = p_outcome, proposed_by = auth.uid(), proposed_at = now()
    from public.bets b
   where l.id = p_leg_id and b.id = l.bet_id
     and b.status = 'aperta' and l.status = 'aperta' and l.proposed_outcome is null;
  if not found then
    raise exception 'La selezione non è aperta oppure ha già un esito proposto';
  end if;
end;
$$;

-- ---------- Ritira la proposta su una selezione ----------
create or replace function public.withdraw_leg_proposal(p_leg_id bigint)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  update public.bet_legs
     set proposed_outcome = null, proposed_by = null, proposed_at = null
   where id = p_leg_id and status = 'aperta' and proposed_by = auth.uid();
  if not found then
    raise exception 'Puoi ritirare solo una tua proposta su una selezione aperta';
  end if;
end;
$$;

-- ---------- Conferma l'esito di una selezione ----------
create or replace function public.confirm_leg_outcome(p_leg_id bigint)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_leg    public.bet_legs%rowtype;
  v_bet    public.bets%rowtype;
  v_open   integer;
  v_won    integer;
  v_odds   numeric;
  v_payout integer;
begin
  if auth.uid() is null then
    raise exception 'Devi essere loggato';
  end if;

  select * into v_leg from public.bet_legs where id = p_leg_id;
  if not found then
    raise exception 'Selezione non trovata';
  end if;
  select * into v_bet from public.bets where id = v_leg.bet_id for update;
  select * into v_leg from public.bet_legs where id = p_leg_id for update;
  if v_bet.status <> 'aperta' then
    raise exception 'La multipla è già chiusa';
  end if;
  if v_leg.status <> 'aperta' then
    raise exception 'La selezione è già chiusa';
  end if;
  if v_leg.proposed_outcome is null then
    raise exception 'Nessun esito da confermare';
  end if;
  if v_leg.proposed_by = auth.uid() then
    raise exception 'Non puoi confermare un esito proposto da te';
  end if;

  update public.bet_legs
     set status = v_leg.proposed_outcome, confirmed_by = auth.uid(), closed_at = now()
   where id = p_leg_id;

  if v_leg.proposed_outcome = 'persa' then
    update public.bets
       set status = 'persa', payout = 0, confirmed_by = auth.uid(), closed_at = now()
     where id = v_bet.id;
    -- le altre selezioni non contano più
    update public.bet_legs
       set proposed_outcome = null, proposed_by = null, proposed_at = null
     where bet_id = v_bet.id and status = 'aperta';
    return;
  end if;

  select count(*) filter (where status = 'aperta'),
         count(*) filter (where status = 'vinta')
    into v_open, v_won
    from public.bet_legs where bet_id = v_bet.id;
  if v_open > 0 then
    return;   -- mancano altre selezioni
  end if;

  if v_won = 0 then
    -- tutte annullate: rimborso
    update public.bets
       set status = 'annullata', payout = v_bet.stake, confirmed_by = auth.uid(), closed_at = now()
     where id = v_bet.id;
    update public.profiles set balance = balance + v_bet.stake where id = v_bet.user_id;
    return;
  end if;

  -- quota finale = prodotto delle selezioni vinte
  v_odds := 1;
  for v_leg in select * from public.bet_legs where bet_id = v_bet.id and status = 'vinta' loop
    v_odds := v_odds * v_leg.odds;
  end loop;
  v_odds := round(v_odds, 2);
  v_payout := round(v_bet.stake * v_odds)::integer;
  update public.bets
     set status = 'vinta', odds = v_odds, payout = v_payout, confirmed_by = auth.uid(), closed_at = now()
   where id = v_bet.id;
  update public.profiles set balance = balance + v_payout where id = v_bet.user_id;
end;
$$;

revoke execute on function public.place_multiple(jsonb, numeric, text) from public, anon;
revoke execute on function public.propose_leg_outcome(bigint, text)    from public, anon;
revoke execute on function public.withdraw_leg_proposal(bigint)        from public, anon;
revoke execute on function public.confirm_leg_outcome(bigint)          from public, anon;
grant  execute on function public.place_multiple(jsonb, numeric, text) to authenticated;
grant  execute on function public.propose_leg_outcome(bigint, text)    to authenticated;
grant  execute on function public.withdraw_leg_proposal(bigint)        to authenticated;
grant  execute on function public.confirm_leg_outcome(bigint)          to authenticated;
