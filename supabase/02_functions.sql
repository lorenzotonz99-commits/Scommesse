-- =====================================================================
-- 02_functions.sql — Trigger di registrazione e funzioni di gioco
-- Eseguire dopo 01_schema.sql. Si può rieseguire senza problemi.
-- =====================================================================

-- ---------- Nuovo utente → profilo (il primo è admin) ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_base  text;
  v_name  text;
  v_first boolean;
  v_n     integer := 1;
begin
  -- Evita che due registrazioni contemporanee diventino entrambe "prime"
  -- o prendano lo stesso nome.
  perform pg_advisory_xact_lock(7240117);

  v_base := left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
                          split_part(coalesce(new.email, ''), '@', 1)), 26);
  if char_length(trim(v_base)) < 2 then
    v_base := 'Giocatore';
  end if;

  -- Se il nome è già preso aggiunge un numero: "Marco", "Marco 2", ...
  v_name := v_base;
  while exists (select 1 from public.profiles where lower(trim(display_name)) = lower(trim(v_name))) loop
    v_n := v_n + 1;
    v_name := v_base || ' ' || v_n;
  end loop;

  select not exists (select 1 from public.profiles) into v_first;

  insert into public.profiles (id, display_name, is_admin)
  values (new.id, v_name, v_first);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Nome disponibile? (usato prima della registrazione) ----------
create or replace function public.is_name_available(p_name text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select not exists (
    select 1 from public.profiles where lower(trim(display_name)) = lower(trim(p_name))
  );
$$;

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

    select o.id, o.label, o.odds, m.id as market_id, m.title, m.kind, m.active
      into v_opt
      from public.market_options o
      join public.markets m on m.id = o.market_id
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

    insert into public.bets (user_id, option_id, market_id, market_title, option_label, kind, odds, stake, note)
    values (v_uid, v_opt.id, v_opt.market_id, v_opt.title, v_opt.label, v_opt.kind, v_opt.odds, v_stake, v_note);
  end loop;

  update public.profiles set balance = balance - v_total
   where id = v_uid
   returning balance into v_balance;
  return v_balance;
end;
$$;

-- ---------- Proponi un esito ----------
create or replace function public.propose_outcome(p_bet_id bigint, p_outcome text)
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
  update public.bets
     set proposed_outcome = p_outcome, proposed_by = auth.uid(), proposed_at = now()
   where id = p_bet_id and status = 'aperta' and proposed_outcome is null;
  if not found then
    raise exception 'La scommessa non è aperta oppure ha già un esito proposto';
  end if;
end;
$$;

-- ---------- Ritira la proposta (solo chi l'ha fatta) ----------
create or replace function public.withdraw_proposal(p_bet_id bigint)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  update public.bets
     set proposed_outcome = null, proposed_by = null, proposed_at = null
   where id = p_bet_id and status = 'aperta' and proposed_by = auth.uid();
  if not found then
    raise exception 'Puoi ritirare solo una tua proposta su una scommessa aperta';
  end if;
end;
$$;

-- ---------- Conferma l'esito (chiunque tranne chi l'ha proposto) ----------
create or replace function public.confirm_outcome(p_bet_id bigint)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_bet    public.bets%rowtype;
  v_payout integer;
begin
  if auth.uid() is null then
    raise exception 'Devi essere loggato';
  end if;

  select * into v_bet from public.bets where id = p_bet_id for update;
  if not found then
    raise exception 'Scommessa non trovata';
  end if;
  if v_bet.status <> 'aperta' then
    raise exception 'La scommessa è già chiusa';
  end if;
  if v_bet.proposed_outcome is null then
    raise exception 'Nessun esito da confermare';
  end if;
  if v_bet.proposed_by = auth.uid() then
    raise exception 'Non puoi confermare un esito proposto da te';
  end if;

  v_payout := case v_bet.proposed_outcome
                when 'vinta'     then round(v_bet.stake * v_bet.odds)::integer
                when 'annullata' then v_bet.stake
                else 0
              end;

  update public.bets
     set status = v_bet.proposed_outcome,
         payout = v_payout,
         confirmed_by = auth.uid(),
         closed_at = now()
   where id = p_bet_id;

  if v_payout > 0 then
    update public.profiles set balance = balance + v_payout where id = v_bet.user_id;
  end if;
end;
$$;

-- ---------- Ricarica ----------
create or replace function public.add_topup(p_tokens integer, p_euro numeric default null)
returns integer   -- nuovo saldo
language plpgsql security definer set search_path = public
as $$
declare
  v_balance integer;
begin
  if auth.uid() is null then
    raise exception 'Devi essere loggato';
  end if;
  if p_tokens is null or p_tokens < 1 or p_tokens > 100000 then
    raise exception 'Importo token non valido (da 1 a 100.000)';
  end if;
  if p_euro is not null and p_euro < 0 then
    raise exception 'Importo in euro non valido';
  end if;

  insert into public.topups (user_id, tokens, euro) values (auth.uid(), p_tokens, p_euro);
  update public.profiles set balance = balance + p_tokens
   where id = auth.uid()
   returning balance into v_balance;
  return v_balance;
end;
$$;

-- ---------- Nomina admin ----------
create or replace function public.set_admin(p_user_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Solo un admin può nominare altri admin';
  end if;
  update public.profiles set is_admin = true where id = p_user_id;
  if not found then
    raise exception 'Giocatore non trovato';
  end if;
end;
$$;

-- ---------- Classifica mensile ----------
-- Contano solo le scommesse VINTE o PERSE chiuse (confermate) nel mese,
-- secondo l'ora italiana. Le annullate non contano.
create or replace function public.leaderboard(p_month date)
returns table (
  user_id        uuid,
  display_name   text,
  closed_count   integer,
  won_count      integer,
  lost_count     integer,
  win_pct        numeric,
  skill_points   numeric,
  status_points  numeric,
  multiplier     numeric,
  points         numeric,
  qualified      boolean
)
language sql stable security definer set search_path = public
as $$
  with bounds as (
    select (date_trunc('month', p_month::timestamp) at time zone 'Europe/Rome') as start_ts,
           ((date_trunc('month', p_month::timestamp) + interval '1 month') at time zone 'Europe/Rome') as end_ts
  ),
  agg as (
    select b.user_id,
           count(*)::integer                                   as closed_count,
           count(*) filter (where b.status = 'vinta')::integer as won_count,
           count(*) filter (where b.status = 'persa')::integer as lost_count,
           sum(case when b.status = 'vinta'
                    then (b.odds - 1) * (case when b.kind = 'speciale' then 1.2 else 1.0 end)
                    else -1 end)                               as skill,
           sum(b.stake * (case when b.kind = 'speciale' then 1.00 else 0.25 end)) as status_pts
      from public.bets b, bounds
     where b.status in ('vinta', 'persa')
       and b.closed_at >= bounds.start_ts
       and b.closed_at <  bounds.end_ts
     group by b.user_id
  ),
  righe as (
    select p.id                                   as user_id,
           p.display_name                         as display_name,
           coalesce(a.closed_count, 0)            as closed_count,
           coalesce(a.won_count, 0)               as won_count,
           coalesce(a.lost_count, 0)              as lost_count,
           case when coalesce(a.closed_count, 0) > 0
                then a.won_count::numeric / a.closed_count * 100
                else 0 end                        as win_pct,
           coalesce(a.skill, 0)                   as skill,
           coalesce(a.status_pts, 0)              as status_pts,
           case when coalesce(a.status_pts, 0) >= 1250 then 1.30
                when coalesce(a.status_pts, 0) >=  625 then 1.20
                when coalesce(a.status_pts, 0) >=  250 then 1.10
                else 1.00 end                     as mult
      from public.profiles p
      left join agg a on a.user_id = p.id
  )
  select r.user_id,
         r.display_name,
         r.closed_count,
         r.won_count,
         r.lost_count,
         round(r.win_pct, 1),
         round(r.skill, 2),
         r.status_pts,
         r.mult,
         round(case when r.skill > 0 then r.skill * r.mult else r.skill end, 2),
         r.closed_count >= 15
    from righe r
   order by (r.closed_count >= 15) desc,
            case when r.skill > 0 then r.skill * r.mult else r.skill end desc,
            r.win_pct desc,
            r.display_name;
$$;

-- Mesi con almeno una scommessa chiusa (per il selettore).
create or replace function public.leaderboard_months()
returns setof date
language sql stable security definer set search_path = public
as $$
  select distinct date_trunc('month', closed_at at time zone 'Europe/Rome')::date as m
    from public.bets
   where closed_at is not null
   order by m desc;
$$;

-- ---------- Permessi di esecuzione ----------
revoke execute on function public.place_bets(jsonb)                from public, anon;
revoke execute on function public.propose_outcome(bigint, text)    from public, anon;
revoke execute on function public.withdraw_proposal(bigint)        from public, anon;
revoke execute on function public.confirm_outcome(bigint)          from public, anon;
revoke execute on function public.add_topup(integer, numeric)      from public, anon;
revoke execute on function public.set_admin(uuid)                  from public, anon;
revoke execute on function public.leaderboard(date)                from public, anon;
revoke execute on function public.leaderboard_months()             from public, anon;
revoke execute on function public.handle_new_user()                from public, anon, authenticated;

grant execute on function public.place_bets(jsonb)                 to authenticated;
grant execute on function public.propose_outcome(bigint, text)     to authenticated;
grant execute on function public.withdraw_proposal(bigint)         to authenticated;
grant execute on function public.confirm_outcome(bigint)           to authenticated;
grant execute on function public.add_topup(integer, numeric)       to authenticated;
grant execute on function public.set_admin(uuid)                   to authenticated;
grant execute on function public.leaderboard(date)                 to authenticated;
grant execute on function public.leaderboard_months()              to authenticated;
grant execute on function public.is_name_available(text)           to anon, authenticated;
