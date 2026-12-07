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
-- La funzione place_bets si trova in 06_mercati_orario.sql (quote live + mercati a orario).
