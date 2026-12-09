import { createHmac, timingSafeEqual } from 'node:crypto';

/** Minimal Bachs client: hosted checkout sessions + webhook verification. Docs: https://docs.bachs.io */
export interface BachsConfig {
  secretKey: string; // sk_sandbox_… or sk_live_…
  webhookSecret?: string; // the signing secret of the webhook endpoint (not an API key)
  baseUrl?: string; // defaults from the key: sandbox-api.bachs.io for sk_sandbox_, else api.bachs.io
}

export interface CheckoutSession {
  checkout_id: string;
  checkout_url?: string;
  status: 'open' | 'completed' | 'expired' | 'cancelled' | string;
  payment_status?: string | null;
  reference?: string | null;
  metadata?: Record<string, string> | null;
  amount?: string | null;
  currency?: string | null;
  charge?: { payment_id?: string; id?: string; status?: string } | null;
}

export interface WebhookEvent { id: string; type: string; created_at: string; data: Record<string, unknown> }

export class BachsError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string | null;
  constructor(status: number, code: string, message: string, requestId?: string | null) {
    super(message);
    this.status = status; this.code = code; this.requestId = requestId;
  }
}

export class Bachs {
  readonly baseUrl: string;
  readonly sandbox: boolean;
  private cfg: BachsConfig;
  constructor(cfg: BachsConfig) {
    this.cfg = cfg;
    this.sandbox = !cfg.secretKey.startsWith('sk_live_');
    this.baseUrl = (cfg.baseUrl || (this.sandbox ? 'https://sandbox-api.bachs.io' : 'https://api.bachs.io')).replace(/\/$/, '');
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.cfg.secretKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new BachsError(0, 'NETWORK', `Could not reach Bachs: ${(e as Error).message}`);
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try { json = text ? JSON.parse(text) : {}; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      throw new BachsError(res.status, String(json.error_code ?? res.status), String(json.detail ?? text.slice(0, 200) ?? res.statusText), res.headers.get('x-request-id'));
    }
    return json as T;
  }

  /** Create a hosted checkout for a fixed amount (major units, e.g. "500.00"). */
  createCheckout(p: { amount: string; currency: string; reference: string; metadata: Record<string, string>; idempotencyKey: string; successUrl?: string; cancelUrl?: string }) {
    return this.call<CheckoutSession & { checkout_url: string }>('POST', '/v1/checkout-sessions', {
      pricing: { currency: p.currency, amount: p.amount },
      reference: p.reference,
      metadata: p.metadata,
      expires_in_minutes: 30,
      // hosted page only (the overlay closes itself); Bachs appends ?checkout_id=… and refuses localhost
      ...(p.successUrl ? { success_url: p.successUrl } : {}),
      ...(p.cancelUrl ? { cancel_url: p.cancelUrl } : {}),
    }, p.idempotencyKey);
  }

  getCheckout(checkoutId: string) {
    return this.call<CheckoutSession>('GET', `/v1/checkout-sessions/${encodeURIComponent(checkoutId)}`);
  }

  /**
   * Check a webhook delivery's signature (HMAC-SHA256 over "{timestamp}.{raw body}") and parse it.
   * Throws if the signature is missing, wrong, or older than `toleranceSec`.
   */
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>, toleranceSec = 300): WebhookEvent {
    const secret = this.cfg.webhookSecret;
    if (!secret) throw new BachsError(400, 'NO_SECRET', 'Webhook signing secret not configured');
    const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v; };
    let ts = '', sigs: string[] = [];
    const v2 = h('x-bachs-signature-v2');
    if (v2) {
      for (const part of v2.split(',')) {
        const [k, v] = part.trim().split('=');
        if (k === 't') ts = v;
        else if (k === 'v1' && v) sigs.push(v);
      }
    } else {
      ts = h('x-bachs-timestamp') ?? '';
      sigs = [h('x-bachs-signature') ?? ''].filter(Boolean);
    }
    const t = Number(ts);
    if (!ts || !Number.isFinite(t) || !sigs.length) throw new BachsError(400, 'BAD_SIGNATURE', 'Missing signature headers');
    if (Math.abs(Date.now() / 1000 - t) > toleranceSec) throw new BachsError(400, 'BAD_SIGNATURE', 'Timestamp outside tolerance');
    const expected = Buffer.from(createHmac('sha256', secret).update(`${ts}.`).update(raw).digest('hex'), 'hex');
    const ok = sigs.some((s) => {
      const got = Buffer.from(s, 'hex');
      return got.length === expected.length && timingSafeEqual(got, expected);
    });
    if (!ok) throw new BachsError(400, 'BAD_SIGNATURE', 'Signature mismatch');
    return JSON.parse(raw.toString('utf8')) as WebhookEvent;
  }
}
