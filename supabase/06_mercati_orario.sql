-- =====================================================================
-- 06_mercati_orario.sql — Mercati "a orario" (es. "A che ora arriva")
-- Eseguire dopo 01–05. Si può rieseguire senza problemi.
--
-- In un mercato a orario ogni opzione è una fascia oraria:
--   slot_from = inizio della fascia
--   slot_to   = fine della fascia (vuoto = "dalle … in poi")
--   odds      = quota iniziale
-- Regola: il tempo che passa "consuma" le fasce. Ogni fascia pesa
-- 1/quota iniziale; la parte di fascia già trascorsa non conta più.
-- Quota di una fascia = (somma dei pesi rimasti) / (peso rimasto della
-- fascia × somma dei pesi iniziali), tra 1,05 e 50, ricalcolata al minuto.
-- Chiusura automatica: N minuti prima della fine della fascia
-- (close_before_min del mercato, di base 2); la fascia "in poi" chiude
-- quando inizia.
-- =====================================================================

alter table public.markets add column if not exists timed boolean not null default false;
alter table public.markets add column if not exists close_before_min integer not null default 2;
alter table public.markets drop constraint if exists markets_close_before_check;
alter table public.markets add constraint markets_close_before_check
  check (close_before_min between 0 and 120);

alter table public.market_options add column if not exists slot_from timestamptz;
alter table public.market_options add column if not exists slot_to   timestamptz;
alter table public.market_options drop constraint if exists market_options_slot_check;
alter table public.market_options add constraint market_options_slot_check check (
  slot_to is null or (slot_from is not null and slot_to > slot_from)
);

-- ---------- Chiusura calcolata in automatico ----------
create or replace function public.market_options_timed_fill()
returns trigger
language plpgsql
as $$
declare
  v_timed  boolean;
  v_before integer;
begin
  select timed, close_before_min into v_timed, v_before
    from public.markets where id = new.market_id;
  if coalesce(v_timed, false) then
    -- nei mercati a orario la quota si calcola dalle fasce
    new.odds_end  := null;
    new.ramp_from := null;
    new.ramp_to   := null;
    if new.slot_from is null then
      new.closes_at := null;
    elsif new.slot_to is null then
      new.closes_at := new.slot_from;
    else
      new.closes_at := new.slot_to - make_interval(mins => v_before);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists market_options_timed_fill on public.market_options;
create trigger market_options_timed_fill
  before insert or update on public.market_options
  for each row execute function public.market_options_timed_fill();

-- Se cambia il mercato (a orario sì/no, minuti di anticipo) ricalcolo le opzioni.
create or replace function public.markets_timed_refresh()
returns trigger
language plpgsql
as $$
begin
  if new.timed and (new.timed is distinct from old.timed
                    or new.close_before_min is distinct from old.close_before_min) then
    update public.market_options set slot_from = slot_from where market_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists markets_timed_refresh on public.markets;
create trigger markets_timed_refresh
  after update on public.markets
  for each row execute function public.markets_timed_refresh();

-- ---------- Quota di una fascia in un certo istante ----------
-- Calcolo in double precision nello stesso ordine di src/odds.js, così sito
-- e database ottengono gli stessi numeri.
create or replace function public.timed_odds(p_option_id bigint, p_at timestamptz default now())
returns numeric
language plpgsql stable
as $$
declare
  t       bigint := floor(extract(epoch from p_at) / 60)::bigint;
  v_mkt   bigint;
  r       record;
  f       bigint;
  tt      bigint;
  p       double precision;
  rem     double precision;
  v_tot   double precision := 0;   -- somma pesi iniziali
  v_sum   double precision := 0;   -- somma pesi rimasti
  v_mine  double precision;
  x       double precision;
begin
  select market_id into v_mkt from public.market_options where id = p_option_id;
  if v_mkt is null then
    return null;
  end if;
  for r in select id, odds, slot_from, slot_to
             from public.market_options where market_id = v_mkt order by id loop
    p := 1.0::double precision / r.odds::double precision;
    if r.slot_from is null or r.slot_to is null then
      rem := 1;
    else
      f  := floor(extract(epoch from r.slot_from) / 60)::bigint;
      tt := floor(extract(epoch from r.slot_to) / 60)::bigint;
      if t <= f then
        rem := 1;
      elsif t >= tt then
        rem := 0;
      else
        rem := (tt - t)::double precision / (tt - f)::double precision;
      end if;
    end if;
    v_tot := v_tot + p;
    v_sum := v_sum + p * rem;
    if r.id = p_option_id then
      v_mine := p * rem;
    end if;
  end loop;
  if v_mine <= 0 then
    return 50;
  end if;
  x := v_sum / (v_mine * v_tot);
  x := least(greatest(x, 1.05::double precision), 50::double precision);
  return floor(x * 100 + 0.5)::numeric / 100;
end;
$$;

-- ---------- Quota attuale di un'opzione, qualsiasi tipo ----------
create or replace function public.current_option_odds(o public.market_options, p_at timestamptz default now())
returns numeric
language plpgsql stable
as $$
begin
  if exists (select 1 from public.markets where id = o.market_id and timed) then
    return public.timed_odds(o.id, p_at);
  end if;
  return public.option_odds(o, p_at);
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
  v_ok       boolean;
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
           public.current_option_odds(o, now())                       as odds_now,
           public.current_option_odds(o, now() - interval '1 minute') as odds_prev,
           m.id as market_id, m.title, m.kind, m.active, m.timed,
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
    if v_opt.timed then
      -- calcolo con decimali: tollero 1 centesimo di arrotondamento
      v_ok := v_expected is not null
              and (abs(v_expected - v_opt.odds_now) <= 0.01 or abs(v_expected - v_opt.odds_prev) <= 0.01);
    else
      v_ok := v_expected is not null and v_expected in (v_opt.odds_now, v_opt.odds_prev);
    end if;
    if not v_ok then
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
