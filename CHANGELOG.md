# Changelog

All notable changes to Lalia. The API follows [semantic versioning](https://semver.org/): the version is
`info.version` in `lalia/openapi.yaml`. v1 never changes in a breaking way; breaking changes go to `/api/v2`.

## 1.0.0 — 2026-11-30

### API
- All endpoints under `/api/v1`, described in `lalia/openapi.yaml` (OpenAPI 3.1), served at `/api/v1/openapi.json`,
  reference page at `/api/docs`.
- New: `GET/PUT /state`, `GET /state/revision`, `POST /state/reset`; `GET /products`, `GET/PATCH /products/{id}`;
  `GET/POST /stock-movements`; `GET /customers[/{id}]`, `GET /vendors[/{id}]`; `GET/POST /orders`, `GET /orders/{id}`;
  `GET /purchase-orders[/{id}]`; `GET/POST /ledger-entries`, `GET /ledger-entries/{id}`; `GET /audit-log`;
  `GET/POST /inventory/sync-runs`, `GET /inventory/sync-runs/{id}`, `POST /inventory/sync-runs/{id}/decisions`,
  `POST /inventory/imports`; `GET /metrics`, `GET /admin/backup`; `/webhooks/whatsapp`, `/webhooks/ivr`.
- One error format: `{"error": {"code", "message", "details", "request_id"}}`.
- Request bodies validated (pydantic); unknown fields rejected.
- Cursor pagination (`limit`, `cursor`, `updated_since`, filters) → `{"data", "next_cursor"}`.
- `If-Match` / `revision` required on PATCH and PUT (409 when stale); `Idempotency-Key` on creating POSTs.
- API keys (`API_KEYS`), session + CSRF for the shop's pages, CORS for configured origins, per-client rate limits
  (stricter on speech), `X-Request-ID` on every response, structured JSON logs.
- **Deprecated** (still working, with a `Deprecation` header): `/api/health`, `/api/transcribe`, `/api/translate`,
  `/api/understand`, `/webhook/whatsapp`, `/webhook/ivr` → their `/api/v1` paths. Error bodies on these paths now use
  the one error format; the `fallback` and `attempts` fields are kept at the top level.

### App
- Server-side SQLite database with migrations, audit log and stock movements; the browser state is a cache.
- Products matched with the shop's inventory software (CSV / XLSX / JSON export or REST endpoint).
- New Lalia logo and favicon (header, PDFs, README); one waveform voice icon for every voice input.
- Fix: "the item being discussed" on a vendor call no longer depends on two changes landing in different milliseconds.
