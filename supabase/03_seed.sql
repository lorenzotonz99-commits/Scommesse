-- =====================================================================
-- 03_seed.sql — Mercati iniziali
-- Eseguire UNA SOLA VOLTA dopo 01 e 02 (rieseguendolo si duplicano).
-- =====================================================================

do $$
declare
  v_id bigint;
begin
  -- ---------------- Singole ----------------
  insert into public.markets (title, kind, sort_order) values ('Riascolta l''audio', 'singola', 10) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values
    (v_id, 'Sì', 1.20, 1), (v_id, 'No', 4.50, 2);

  insert into public.markets (title, kind, sort_order) values ('Quante volte riascolta l''audio', 'singola', 20) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values
    (v_id, '0', 4.50, 1), (v_id, '1', 2.60, 2), (v_id, '2', 3.50, 3), (v_id, '3 o più', 6.00, 4);

  insert into public.markets (title, kind, sort_order) values ('Apre la chat ed esce senza scrivere', 'singola', 30) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values
    (v_id, 'Sì', 2.10, 1), (v_id, 'No', 1.70, 2);

  insert into public.markets (title, kind, sort_order) values ('Scrive, cancella tutto e riscrive', 'singola', 40) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values
    (v_id, 'Sì', 1.80, 1), (v_id, 'No', 2.00, 2);

  insert into public.markets (title, kind, sort_order) values ('Fa l''anteprima (tiene premuta la chat)', 'singola', 50) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values
    (v_id, 'Sì', 1.30, 1), (v_id, 'No', 3.40, 2);

  insert into public.markets (title, kind, sort_order) values ('Quante anteprime fa', 'singola', 60) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values
    (v_id, 'Al massimo 1', 2.00, 1), (v_id, '2 o più', 1.75, 2), (v_id, '4 o più', 3.80, 3);

  -- ---------------- Speciali (opzione unica "Sì") ----------------
  insert into public.markets (title, kind, sort_order) values ('Cancella e riscrive almeno 3 volte lo stesso messaggio', 'speciale', 110) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 5.00, 1);

  insert into public.markets (title, kind, sort_order) values ('Tripletta (audio + riascolto + cancella e riscrive)', 'speciale', 120) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 4.50, 1);

  insert into public.markets (title, kind, sort_order) values ('Manda l''audio e poi lo elimina', 'speciale', 130) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 9.00, 1);

  insert into public.markets (title, kind, sort_order) values ('Fa l''anteprima e poi non apre la chat', 'speciale', 140) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 2.20, 1);

  insert into public.markets (title, kind, sort_order) values ('Fa l''anteprima, poi apre la chat e risponde subito', 'speciale', 150) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 3.50, 1);

  insert into public.markets (title, kind, sort_order) values ('Anteprima sulla stessa chat 2 volte di fila', 'speciale', 160) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 4.00, 1);

  insert into public.markets (title, kind, sort_order) values ('Combo spia (anteprima + apre la chat + esce senza scrivere)', 'speciale', 170) returning id into v_id;
  insert into public.market_options (market_id, label, odds, sort_order) values (v_id, 'Sì', 5.50, 1);
end;
$$;
