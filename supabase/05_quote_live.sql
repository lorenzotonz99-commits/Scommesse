-- =====================================================================
-- 05_quote_live.sql — Quote che cambiano con l'orario e chiusura automatica
-- Eseguire dopo 01–04. Si può rieseguire senza problemi.
--
-- Per ogni opzione (tutto facoltativo):
--   odds       = quota iniziale (campo già esistente)
--   odds_end   = quota finale
--   ramp_from  = da quando la quota inizia a cambiare
--   ramp_to    = quando arriva alla quota finale
--   closes_at  = da quando l'opzione non si può più giocare
-- Tra ramp_from e ramp_to la quota passa in linea retta dalla iniziale
-- alla finale, ricalcolata ogni minuto e arrotondata a 2 decimali.
-- =====================================================================

alter table public.market_options add column if not exists odds_end  numeric(6,2);
alter table public.market_options add column if not exists ramp_from timestamptz;
alter table public.market_options add column if not exists ramp_to   timestamptz;
alter table public.market_options add column if not exists closes_at timestamptz;

alter table public.market_options drop constraint if exists market_options_live_check;
alter table public.market_options add constraint market_options_live_check check (
  (odds_end is null and ramp_from is null and ramp_to is null)
  or (odds_end is not null and odds_end > 1 and odds_end <= 1000
      and ramp_from is not null and ramp_to is not null and ramp_to > ramp_from)
);

-- ---------- Quota di un'opzione in un certo istante ----------
-- Calcolo in centesimi interi, così il sito (src/odds.js) ottiene
-- esattamente gli stessi numeri.
create or replace function public.option_odds(o public.market_options, p_at timestamptz default now())
returns numeric
language plpgsql stable
as $$
declare
  t   timestamptz := date_trunc('minute', p_at);
  f   timestamptz;
  tt  timestamptz;
  tot bigint;
  m   bigint;
  s   bigint;
  e   bigint;
begin
  if o.odds_end is null or o.ramp_from is null or o.ramp_to is null then
    return o.odds;
  end if;
  f  := date_trunc('minute', o.ramp_from);
  tt := date_trunc('minute', o.ramp_to);
  if t <= f then
    return o.odds;
  end if;
  if t >= tt then
    return o.odds_end;
  end if;
  tot := (extract(epoch from tt - f) / 60)::bigint;
  m   := (extract(epoch from t - f) / 60)::bigint;
  s   := round(o.odds * 100)::bigint;
  e   := round(o.odds_end * 100)::bigint;
  return round((s * tot + (e - s) * m)::numeric / tot) / 100;
end;
$$;

-- ---------- Piazza le scommesse della schedina ----------
-- p_selections: [{ "option_id": 1, "stake": 50, "expected_odds": 1.20, "note": "..." }, ...]
-- Ogni selezione diventa una scommessa singola. Tutto o niente.
-- La quota inviata è accettata se è quella di questo minuto o del minuto
-- prima (orologio del telefono un po' sfasato / conferma a cavallo del minuto).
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

    select o.id, o.label, o.closes_at,
           public.option_odds(o, now())                       as odds_now,
           public.option_odds(o, now() - interval '1 minute') as odds_prev,
           m.id as market_id, m.title, m.kind, m.active,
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
    if v_opt.closes_at is not null and now() >= v_opt.closes_at then
      raise exception 'Le scommesse su "% – %" sono chiuse', v_opt.title, v_opt.label;
    end if;
    if v_expected is null or v_expected not in (v_opt.odds_now, v_opt.odds_prev) then
      raise exception 'La quota di "% – %" è cambiata: ora è %', v_opt.title, v_opt.label, v_opt.odds_now;
    end if;

    v_total := v_total + v_stake;
    if v_total > v_balance then
      raise exception 'Saldo insufficiente: hai % token, la schedina ne richiede almeno %', v_balance, v_total;
    end if;

    v_note := nullif(left(trim(coalesce(v_sel ->> 'note', '')), 200), '');

    insert into public.bets (user_id, option_id, market_id, character_name, market_title, option_label, kind, odds, stake, note)
    values (v_uid, v_opt.id, v_opt.market_id, v_opt.character_name, v_opt.title, v_opt.label, v_opt.kind, v_expected, v_stake, v_note);
  end loop;

  update public.profiles set balance = balance - v_total
   where id = v_uid
   returning balance into v_balance;
  return v_balance;
end;
$$;

revoke execute on function public.place_bets(jsonb) from public, anon;
grant  execute on function public.place_bets(jsonb) to authenticated;
