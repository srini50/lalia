<p><img src="static/img/lalia-logo.svg" alt="Lalia" height="56"></p>

# Lalia: Your Voice. Your Local Store

Voice-first ordering for **Vel Mart**, a supermarket in Tamil Nadu. Every day the shopkeeper orders stock from
vendors by phone and customers order by voice, and spoken orders cause mistakes in items, quantities and rates.
Lalia turns every conversation into a **checked, corrected, written record**: transcript, purchase order PDF,
vendor confirmation, goods received note and bill.

Speech in Tamil, Tanglish and English, mixed in one sentence, with market slang ("oru moota" = one sack,
"petti" = box) and numbers in either language.

## Quick start (Docker, one command)

```bash
docker compose up --build
```

Open **http://localhost:3000**. No keys or `.env` file are needed: speech then uses the browser's own recognition
(Chrome/Edge) and the app shows "key not set" for Wispr Flow, Whisper and translation. To turn those on,
copy `.env.example` to `.env`, add the keys, and run the command again.

The database (`data/lalia.db`, SQLite) lives in the named volume `lalia-data`, so orders, purchase orders and the
credit book survive restarts and rebuilds. On first start it is created, migrated and filled with the demo data.

## Run without Docker

```powershell
uv venv .venv
uv pip install --python .venv\Scripts\python.exe -r requirements.txt
.venv\Scripts\python.exe app.py
```

Open http://127.0.0.1:5000 in **Chrome or Edge** (speech recognition needs one of them and an internet
connection; every flow also works by typing or with the demo buttons).

| Page | URL | What it is for |
|---|---|---|
| **Vendor Desk** (main) | `/` | Vendor calls → transcript → draft PO → corrections → locked versions → vendor acknowledgement → delivery check |
| Customer Chat | `/customer` | WhatsApp-style ordering by voice; confirm, pay by cash / UPI / kadan, bill PDF |
| Orders | `/orders` | Orders board, bills (print + PDF), stock (cost, incoming), catalogue |
| Negotiations | `/negotiations` | Price discussions with customers and suppliers, offer cards, voice counter-offers |
| Credit Book | `/credit-book` | Customer kadan and vendor payables, due dates, voice-proof ledger |

All pages share one state kept on the server (SQLite), so open two pages in separate tabs, or two devices, to watch
changes arrive. If the server can't be reached the page keeps working, shows *"Offline: changes saved on this
device"* and saves when it is back. The header sets the language Lalia speaks in, mutes her, or resets the demo.

## Architecture

```
 browser pages (plain JS modules)                  shop's inventory software (Tally, Vyapar, Marg, GoFrugal ...)
   store.js -- GET/PUT /api/v1/state --+              CSV / XLSX / JSON export, or a REST endpoint
   stt.js   -- /api/v1/transcribe ...  |                              |
                                       v                              v
 lalia/routes/      blueprints: pages, api_state, api_resources, api_inventory, api_speech, webhooks, api_admin
        |           (auth, CSRF, rate limits, validation with pydantic, one error format, request IDs)
        v
 lalia/services/    state (save diff + audit), stock (every change is a movement), orders, inventory_sync, seed
        v
 lalia/repositories/   the only modules that run SQL, one per aggregate
        v
 SQLite (WAL, foreign keys on)   data/lalia.db  +  migrations in lalia/migrations/NNN_name.sql
```

- **Revisions:** every save bumps a state revision. A page saving with an old revision (another tab, an inventory
  sync) gets 409 with the current state; `store.js` merges its own changes record by record and saves again.
- **History is never deleted:** removed records are archived; `audit_log` (who, what, before/after, voice / tap / sync /
  api) and `stock_movements` are append-only, enforced by triggers. Stock always equals the sum of its movements.
- **Backup:** copy `data/lalia.db` (with the app stopped), or download a consistent copy from
  `GET /api/v1/admin/backup`. In Docker: `docker compose cp lalia:/app/data/lalia.db ./lalia-backup.db`.

## Products from the shop's inventory software

Lalia's products, prices, cost and stock follow the shop's billing / inventory software. Open **Orders > Stock**:

- **Import file**: upload the software's stock export (CSV, XLSX or JSON). Try `data/inventory_sample.csv`, a
  Tally-style *Stock Summary* that matches the demo catalogue.
- **Sync from inventory**: reads `INVENTORY_SOURCE` from `.env`, a file path or an `https://` endpoint
  (with `INVENTORY_API_KEY`). `INVENTORY_SYNC_MINUTES` syncs automatically.

Columns are mapped by `data/inventory_mapping.json` (defaults cover "Item Code / Stock Item / Group / Closing Stock /
Unit / Purchase Rate / MRP" and the Vyapar, Marg and GoFrugal equivalents; units such as Kgs, Ltr, Nos, Pkt are
normalised). Rows are matched by item code, then Lalia id, exact name, then name or local name ignoring case and
punctuation. A name that only *looks* similar is a suggestion, never applied by itself.

| Situation | What happens |
|---|---|
| Matched item | Price, cost, category and stock updated (stock through an `inventory_sync` stock movement). Tamil name, local names, sack/box sizes and discount rules are kept |
| New item in the inventory | Added, marked **Needs local names** in the Catalogue tab |
| Lalia product not in the export | Listed in the report, never deleted |
| Unit differs (packet vs L), price or cost changes > 20% | Held for the shopkeeper: **Accept** or **Keep ours** |

Each run is one transaction and bumps the state revision, so open pages reload.

## API

Every endpoint is under **`/api/v1`**, described in [`lalia/openapi.yaml`](lalia/openapi.yaml) (OpenAPI 3.1), served
at `/api/v1/openapi.json`, with a reference page at **`/api/docs`**. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

| Resource | Endpoints |
|---|---|
| State | `GET/PUT /state`, `GET /state/revision`, `POST /state/reset` |
| Products | `GET /products`, `GET/PATCH /products/{id}`, `GET/POST /stock-movements` |
| Orders | `GET/POST /orders`, `GET /orders/{id}`, `GET /customers[/{id}]` |
| Purchasing | `GET /purchase-orders[/{id}]`, `GET /vendors[/{id}]` |
| Credit book | `GET/POST /ledger-entries`, `GET /ledger-entries/{id}` |
| Inventory | `GET/POST /inventory/sync-runs`, `GET /inventory/sync-runs/{id}`, `POST /inventory/sync-runs/{id}/decisions`, `POST /inventory/imports` |
| Speech | `POST /transcribe`, `POST /translate`, `POST /understand` |
| System | `GET /health`, `GET /metrics`, `GET /audit-log`, `GET /admin/backup`, webhooks `/webhooks/whatsapp`, `/webhooks/ivr` |

- **Auth:** `Authorization: Bearer <key>` with keys from `API_KEYS` (`name:key,...`). The shop's own pages use a
  session cookie and send `X-CSRF-Token` on writes. With no keys set (development) the API also accepts requests from
  this machine, and logs a warning. Webhooks check the WhatsApp (`X-Hub-Signature-256`) or IVR signature.
- **Errors:** always `{"error": {"code", "message", "details": [{"field", "issue"}], "request_id"}}`, with 400 / 401 /
  403 / 404 / 409 / 413 / 422 / 429 / 501 / 502. Stack traces are only logged, with the request ID.
- **Lists:** `?limit`, `?cursor`, `?updated_since` and filters, answered as `{"data": [...], "next_cursor": ...}`.
- **Safety:** PATCH / PUT need the current revision (`If-Match` or `revision`); POSTs that create orders, ledger
  entries, stock movements or sync runs accept `Idempotency-Key`, so a retry never makes a second bill or payment.
- **Limits:** per client; speech and translation are stricter (`RATE_LIMIT_SPEECH`) because they cost money.
- **Versions:** v1 never changes in a breaking way. The old `/api/health`, `/api/transcribe`, `/api/translate`,
  `/api/understand` still work and answer with a `Deprecation` header pointing at the v1 path.

```bash
curl -H "Authorization: Bearer $KEY" -H "Idempotency-Key: 7f1c" -H "Content-Type: application/json" \
     -d '{"customer_id":"hostel","lines":[{"product_id":"rice","qty":25}],"payment_method":"credit"}' \
     http://localhost:3000/api/v1/orders
```

## Speech to text and translation

```
browser mic ──MediaRecorder──► 16 kHz mono WAV ──► POST /api/transcribe ──► Wispr Flow API ──(fails)──► OpenAI Whisper
     └── browser speech recognition runs alongside: live text while speaking, and the fallback transcript
transcript (original Tamil/Tanglish) ──► rule parser: items, numbers, units   ← orders are built only from this
                                    └──► POST /api/translate (gpt-4o-mini) ──► English line under the transcript
English free-text replies to a Tamil customer ──► gpt-4o-mini ──► Tamil / Tanglish
```

Copy `.env.example` to `.env` and set:

| Setting | What it does |
|---|---|
| `WISPR_API_KEY` | Wispr Flow REST API (`context.dictionary_context` gets the catalogue's local names, vendor names and market slang) |
| `OPENAI_API_KEY` | Whisper fallback and the translation model |
| `STT_PROVIDERS` | Order to try, default `wispr,whisper` |
| `STT_LANGUAGES` | Languages sent to Wispr, default `ta,en` (if Wispr rejects one, Lalia retries with auto-detect) |
| `WHISPER_MODEL` | `whisper-1` (default) returns per-segment confidence; `gpt-4o-transcribe` returns text only |
| `TRANSLATE_MODEL` | Default `gpt-4o-mini` |

- Without keys everything still works: the browser's own recognition is used and no translation line is shown.
- Whisper's low-confidence segments are underlined in the transcript; Lalia keeps the understood items and asks to
  repeat only that part. Wispr returns no confidence, so the parser's own checks decide.
- Translation never decides an amount: a translation that drops or changes a number is discarded, and offer amounts,
  read-backs and confirmations always come from fixed templates.
- Keys stay on the server; audio is sent only to the configured providers and is not stored by the server.
  Logs never contain audio, API keys or full phone numbers.

## Vendor Desk demo (the spec, step by step)

Tap the numbered demo lines on the Vendor Desk (or hold the mic, pick **Shop** / **Vendor**, and say them):

| # | Who | Says | Lalia |
|---|---|---|---|
| 1 | Shop | "Murugan Traders, 50 kilo vengayam, 25 kilo urulai, rate enna?" | Switches to Murugan Traders, draft PO: Onion 50 kg, Potato 25 kg, rates pending |
| 2 | Vendor | "Vengayam 28, urulai 32, naalaikku kaalaila delivery." | Rates + delivery; reads back *"Onion 50 kg × ₹28 = ₹1,400. Potato 25 kg × ₹32 = ₹800. Total ₹2,200. Delivery tomorrow morning. Correct?"* |
| 3–6 | Shop | "Vengayam 40 kilo dhaan" · "Rate 26 nu sonnaru" · "Urulai remove pannu" · "Add 10 kilo inji" | Updates only that line, highlights it, logs old → new, reads back |
| 7–9 | Vendor/Shop | "Inji 125" · "Inji 115 ku tharuviya?" · "120 final" | Price ladder ₹125 → ₹115? → ₹120 |
| 10 | Shop | "Seri, confirm" | Locks **v1**, PO PDF, vendor confirmation (text + Tamil voice) |
| 11 / 12 | Vendor (WhatsApp) | "OK, anuppuren" / "Inji 120 illa, 130" | Acknowledged / dispute reopens **only** that line; accepting makes v2 and re-notifies |
| 13 | Shop | "Inji 8 kilo dhaan" | Change after confirm → draft v2 with the reason; v1 stays viewable |
| 14–16 | Staff | "Vengayam 38 kilo dhaan vandhuchu, oru moota azhugi" · "Inji full-a vandhuchu" · "Bill la vengayam 28" | Goods received check: shortage, damage (1 sack = 10 kg), vendor billed ₹28 vs agreed ₹26 → credit note. **Post GRN** updates stock, cost price and payable |
| 17–24 | | confusable numbers, "fifteen or fifty", rate +36% vs last time, same item twice, 10× usual, sack ↔ kilo, litre or packet, noisy line with an unknown word | Asks, never guesses; unknown items are flagged red, never dropped; confirm stays locked until answered |

Every line has speaker label, time and 🔊; every amount is shown in digits and spoken in words
("aayirathu irunooru rooba"). Documents: PO PDF (each version), goods received note, delivery mismatch report /
credit note, daily purchase summary (**Today's purchase summary** button), customer bill.

## Rules built into the engine

- Nothing is ordered, billed, paid or credited without an explicit voice or tap confirmation.
- Confidence colour per line: **green** sure, **amber** check (unit assumed, conversion, rate missing, fuzzy match), **red** unclear.
- Low confidence → ask. Unknown words → flagged line + "repeat only this part"; understood lines are kept.
- Confusable numbers (ezhu 7 / ezhupathu 70, fifteen / fifty…) are confirmed when the other value fits history better.
- Unit checks: kilo vs gram, litre vs packet, sack/box → kilo (product sack and box sizes in the catalogue).
- Sanity checks: rate > 20% above (or far below) the last paid rate, quantity ≥ 10× usual.
- Duplicates in one call are merged and confirmed; "innum/add" merges, "dhaan" corrects.
- Shop counter-offers ("… ku tharuviya?") are asks, not agreed rates, until the vendor agrees.
- Changes after confirmation create a new version with the reason; the vendor is re-notified. History is never deleted.

## Code map

```
app.py                     Entry point: app = lalia.create_app() (gunicorn "app:app")
lalia/
  __init__.py              create_app(): settings, logging, database + migrations + seed, security, limits, blueprints
  config.py, db.py         Settings from .env; SQLite connection per request, WAL, migrations
  migrations/              001_initial.sql ... (tracked in schema_version)
  models.py, schemas/      API shapes (dataclasses); request validation (pydantic, unknown fields rejected)
  repositories/            SQL, one module per aggregate (products, orders, purchase_orders, ledger, ...)
  services/                state, stock, orders, inventory_sync, seed
  routes/                  pages, api_state, api_resources, api_inventory, api_speech, api_admin, webhooks
  security.py, limits.py   API keys / session + CSRF / CORS; rate limits (Flask-Limiter)
  observability.py         Request IDs, JSON access logs, metrics
  errors.py, http.py       One error format; validation, pagination, If-Match, Idempotency-Key
  speech.py                Wispr Flow / Whisper speech to text and gpt-4o-mini translation
  openapi.yaml             The API contract
data/                      catalogue.json, demo_seed.json (demo data), inventory_mapping.json, inventory_sample.csv
tools/build_seed.py        Rebuilds the demo seed from the browser seed code
templates/                 base.html (layout, nav), one template per page, _dialogs.html
static/img/                lalia-logo.svg, favicon.svg
static/js/
  app.js                   Shared shell: page module loader, nav badges, language/mute/reset, speak-amount, PDFs
  vendor-nlu.js            Shop ↔ vendor speech: quantities vs rates, corrections, asks, disputes, delivery, damage
  vendor-engine.js         Vendor calls: draft PO, questions, read-backs, versions, ack/dispute, GRN, ledger by voice
  vendordesk.js            Vendor Desk UI
  purchasing.js            Vendors (4, with past rates), PO helpers, last paid rate, usual qty, ledger balances
  creditbook.js            Credit Book UI
  docs.js                  PDFs with jsPDF + autoTable (CDN)
  parser.js / lexicon.js   Tamil/Tanglish/English tokens, numbers, units (incl. moota/petti), fuzzy product match
  amounts.js               Amounts ↔ words in Tamil / Tanglish / English, amount from speech
  engine.js, customer.js   Customer chat dialog (orders, offers, complaints, payment step)
  dashboard.js             Orders board, bills, stock, catalogue
  negotiation(s).js, offercard.js   Price negotiations
  store.js, api.js         State from the server (revisions, merge on conflict, offline cache); fetch helper
  inventory.js             Orders > Stock: sync / import from the inventory software, review held changes
  stt.js                   Recording to 16 kHz WAV, /api/v1/transcribe, vocabulary hints, /api/v1/translate with number guard
tests/                     browser: engine-test (84 checks), vendor-test (35), docs-test (5), stt-test (12), inventory-ui (6), ui-drive
                           server:  test_api, test_db, test_state_api, test_inventory_sync, test_api_rules, test_contract (53 tests)
```

Server tests (each uses a temporary database):

```powershell
cd tests; ..\.venv\Scripts\python.exe -m unittest discover -p "test_*.py"
```

Browser tests, with the app running: open `/tests/engine-test.html`, `/tests/vendor-test.html`, `/tests/docs-test.html`,
`/tests/stt-test.html`, `/tests/inventory-ui.html`.

## Notes

- PDFs use standard PDF fonts, which have no Tamil glyphs or ₹ sign: documents show catalogue names with the
  local name in Latin script ("Onion (vengayam)") and "Rs.". Screens and speech use Tamil script.
- Real speaker separation on a phone call needs the telephony side (two channels); here the Shop / Vendor toggle
  labels each line (it switches automatically after each line).
- **Plugging in real services:** WhatsApp / IVR transcripts go to `vendor-engine.turn(vendorId, speaker, text)` and
  `vendorReply(poId, text)` (the signed webhook endpoints are ready for them); an LLM parser can replace
  `vendor-nlu.interpretTurn` with the same output shape; other systems can use the v1 API with an API key.
