# 🎲 Scommesse tra amici

Sito mobile-first per scommettere **token virtuali** tra amici (niente soldi veri).
Stack: Vite + JavaScript, Supabase (database + login), Netlify (hosting) collegato a GitHub.

## Regole in breve
- Ci si registra con email, password e nome. **Il primo registrato è admin**, e può nominare altri admin.
- Si parte con **1.000 token**. Puntata minima **20**, mai più del saldo.
- Vincita = puntata × quota (arrotondata). Annullata = puntata restituita.
- Ogni selezione della schedina diventa una **scommessa singola**.
- Esito: un giocatore lo propone (vinta/persa/annullata), **un altro giocatore** lo conferma. Chi propone può ritirare la proposta.
- Ricariche libere dal Profilo (euro facoltativo, solo promemoria). Non danno punti.
- Classifica mensile (ora italiana, mese di **conferma** dell'esito), minimo 15 scommesse vinte/perse.
  Le annullate non contano in classifica.
- Saldo, puntata minima, quote e regole sugli esiti sono controllati **nel database** (funzioni in `supabase/02_functions.sql`): dal browser non si può scrivere direttamente su saldo e scommesse.

---

## 1. Supabase (database + login)

1. Vai su <https://supabase.com>, crea un account e poi **New project**.
   - Nome: quello che vuoi. Password del database: generala e salvala.
   - Regione: una europea (es. *Frankfurt*).
2. Quando il progetto è pronto: menu a sinistra → **SQL Editor** → **New query**.
   Incolla ed esegui (**Run**), **in quest'ordine**, il contenuto di:
   1. `supabase/01_schema.sql`
   2. `supabase/02_functions.sql`
   3. `supabase/03_seed.sql` ← solo una volta (crea i mercati iniziali)
   4. `supabase/04_personaggi.sql` (personaggi: assegna i mercati iniziali a SELLA)
   5. `supabase/05_quote_live.sql` (quote che cambiano con l'orario e chiusura automatica)
   6. `supabase/06_mercati_orario.sql` (mercati a orario, es. "A che ora arriva")
   7. `supabase/07_multiple.sql` (scommesse multiple)
3. **Authentication → Sign In / Providers → Email**: deve essere attivo.
   - Tra amici è più comodo **disattivare "Confirm email"**: ci si registra e si entra subito.
   - Se la lasci attiva, ognuno riceve una mail di conferma: in quel caso imposta bene gli URL (punto 4 della sezione Netlify).
4. **Project Settings → API** (o *Data API*): copia
   - **Project URL** → `VITE_SUPABASE_URL`
   - **anon public** key → `VITE_SUPABASE_ANON_KEY`

   La chiave *anon* è pubblica per definizione (finisce nel sito): la sicurezza la fanno le regole RLS e le funzioni.
   **Non usare mai la chiave `service_role`** nel sito.

## 2. Prova in locale (facoltativo ma consigliato)

Serve [Node.js](https://nodejs.org) 18 o superiore.

```powershell
Copy-Item .env.example .env
```
Apri `.env` e incolla URL e anon key, poi:

```powershell
npm install
```

```powershell
npm run dev
```

Apri l'indirizzo mostrato (di solito <http://localhost:5173>). **Registrati per primo**, così diventi admin.

## 3. GitHub

1. Crea un account su <https://github.com> se non ce l'hai.
2. Crea un repository vuoto (es. `scommesse-amici`, anche privato) **senza** README.
3. Dalla cartella del progetto:

```powershell
git init
```

```powershell
git add .
```

```powershell
git commit -m "Prima versione"
```

```powershell
git branch -M main
```

```powershell
git remote add origin https://github.com/TUO-UTENTE/scommesse-amici.git
```

```powershell
git push -u origin main
```

Il file `.env` **non** viene caricato (è in `.gitignore`), ed è giusto così.

## 4. Netlify

1. Vai su <https://app.netlify.com>, accedi con GitHub.
2. **Add new site → Import an existing project → GitHub** → scegli il repository.
3. Le impostazioni di build sono già in `netlify.toml` (`npm run build`, cartella `dist`).
   Prima di **Deploy**, apri **Environment variables** e aggiungi:
   - `VITE_SUPABASE_URL` = Project URL
   - `VITE_SUPABASE_ANON_KEY` = anon public key

   (Se le aggiungi dopo: *Site configuration → Environment variables*, poi *Deploys → Trigger deploy*.)
4. Finito il deploy avrai un indirizzo tipo `https://nome-a-caso.netlify.app` (lo puoi rinominare in *Site configuration → Change site name*).
   Torna su Supabase → **Authentication → URL Configuration**:
   - **Site URL**: il tuo indirizzo Netlify
   - **Redirect URLs**: aggiungi lo stesso indirizzo (e `http://localhost:5173` se provi in locale)
5. Da ora ogni `git push` su `main` aggiorna il sito automaticamente.

Consiglio: sul telefono apri il sito e usa "Aggiungi a schermata Home" per averlo come un'app.

---

## Gestione

- **Personaggi**: ogni mercato appartiene a un personaggio (es. SELLA). Nella pagina Quote si tocca un nome e si apre la tendina con i suoi mercati.
- **Quote live**: in Gestisci, il tasto ⏱ di un'opzione imposta quota finale, "dalle"/"alle" e "chiude alle". La quota cambia da sola minuto per minuto e l'opzione si chiude da sola; lo schermo si aggiorna senza ricaricare.
- **Multiple**: con almeno 2 selezioni nella schedina scegli "Multipla": puntata unica, quota = prodotto delle quote (max 500, da 2 a 10 selezioni, una per mercato). Ogni selezione si chiude con proposta e conferma; una persa = multipla persa; le annullate valgono 1. In classifica conta come una scommessa, speciale se ne contiene una.
- **Mercati a orario**: spuntando "A orario" quando crei un mercato, ogni opzione è una fascia ("dalle"/"alle", vuoto = "in poi") con la sua quota iniziale. Il tempo che passa consuma le fasce: quella in corso sale, quelle future scendono. Ogni fascia chiude da sola N minuti prima della fine (di base 2), quella "in poi" quando inizia.
- **Gestisci quote** (solo admin): crea personaggi (nascono vuoti), crea mercati dentro ogni personaggio, aggiungi/elimina opzioni, cambia quote, sospendi/riattiva, rinomina, nomina admin.
  Le scommesse già fatte mantengono la quota del momento.
- Per azzerare tutto (es. nuova stagione): nello SQL Editor
  `truncate public.bets, public.topups; update public.profiles set balance = 1000;`

## Struttura

```
supabase/01_schema.sql     tabelle, vincoli, sicurezza (RLS)
supabase/02_functions.sql  registrazione, scommesse, esiti, ricariche, classifica
supabase/03_seed.sql       mercati iniziali
supabase/04_personaggi.sql personaggi (SELLA, ...)
supabase/05_quote_live.sql quote live e chiusure
supabase/06_mercati_orario.sql mercati a orario e piazzamento scommesse
supabase/07_multiple.sql   scommesse multiple
src/odds.js                formula delle quote live (uguale a quella del database)
src/main.js                avvio, login, barra di navigazione
src/pages/*.js             Quote, Scommesse, Classifica, Profilo, Gestisci quote
src/slip.js                schedina
src/style.css              grafica
```
