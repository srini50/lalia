// api.js — one fetch helper for the Lalia API (/api/v1/…).
//
// The shop's own pages are signed in with a session cookie; every write also sends
// the CSRF token the server put in the `lalia_csrf` cookie. Errors arrive in one
// format: {error: {code, message, details, request_id}}.

function cookie(name) {
  const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

/** Headers every write needs (used by stt.js / nlu.js, which build their own fetch). */
export const csrfHeaders = () => ({ 'X-CSRF-Token': cookie('lalia_csrf') });

/** A key that makes a retried POST safe (the server returns the first result). */
export const idempotencyKey = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error?.message || `HTTP ${status}`);
    this.status = status;
    this.code = data?.error?.code || 'http_error';
    this.details = data?.error?.details || [];
    this.requestId = data?.error?.request_id || null;
    this.data = data;
  }
}

export async function api(path, { method = 'GET', body, headers = {}, idempotency = null, timeout = 20000 } = {}) {
  const h = { Accept: 'application/json', ...headers };
  let payload = body;
  if (body !== undefined && !(body instanceof FormData)) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (method !== 'GET') Object.assign(h, csrfHeaders());
  if (idempotency) h['Idempotency-Key'] = idempotency;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch(path, { method, headers: h, body: payload, credentials: 'same-origin', signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try { data = await r.json(); } catch { /* empty body */ }
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}
