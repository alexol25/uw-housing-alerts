import type {
  EmailDeliveryStatus,
  EmailProviderMode,
  EmailType,
} from '../../shared/types';
import { generateId } from '../crypto';
import {
  type CloudflareEmailAddress,
  type CloudflareEmailMessageBuilder,
  type Env,
  resolveEmailProviderMode,
} from '../env';
import { safeFetch } from '../security/safeFetch';

export interface OutgoingEmailInput {
  userId: string | null;
  recipientEmail: string;
  emailType: EmailType;
  subject: string;
  htmlBody: string;
  textBody: string;
  headers: Record<string, string>;
  matchCount?: number;
  heldBackCount?: number;
}

export interface EmailSendResult {
  outboxId: string;
  deliveryMode: EmailProviderMode;
  deliveryStatus: EmailDeliveryStatus;
  providerMessageId: string | null;
  errorMsg: string | null;
}

export interface EmailProviderAdapter {
  readonly mode: EmailProviderMode;
  deliver(
    email: OutgoingEmailInput,
    env: Env,
    fetchImpl?: typeof fetch,
  ): Promise<{
    deliveryStatus: EmailDeliveryStatus;
    providerMessageId: string | null;
    errorMsg: string | null;
  }>;
}

const outboxOnlyProvider: EmailProviderAdapter = {
  mode: 'outbox_only',
  async deliver() {
    return {
      deliveryStatus: 'logged_only',
      providerMessageId: null,
      errorMsg: null,
    };
  },
};

const resendProvider: EmailProviderAdapter = {
  mode: 'resend',
  async deliver(email, env, fetchImpl) {
    if (!env.RESEND_API_KEY) {
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg: 'RESEND_API_KEY secret is not configured',
      };
    }

    const from = env.FROM_EMAIL || 'UW Housing Alert <onboarding@resend.dev>';
    try {
      const res = await safeFetch('https://api.resend.com/emails', {
        category: 'email',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [email.recipientEmail],
          subject: email.subject,
          html: email.htmlBody,
          text: email.textBody,
          headers: email.headers,
        }),
        timeoutMs: 12_000,
        maxBytes: 64_000,
        fetchImpl,
      });

      if (!res.ok) {
        return {
          deliveryStatus: 'failed',
          providerMessageId: null,
          errorMsg: `Resend HTTP ${res.status}: ${res.text.slice(0, 240)}`,
        };
      }

      let id: string | null = null;
      try {
        const body = JSON.parse(res.text) as { id?: string };
        id = typeof body.id === 'string' ? body.id : null;
      } catch {
        // ignore JSON parse issues on non-JSON 2xx
      }

      return {
        deliveryStatus: 'sent',
        providerMessageId: id,
        errorMsg: null,
      };
    } catch (err) {
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg: err instanceof Error ? err.message.slice(0, 240) : 'Resend delivery failed',
      };
    }
  },
};

function extractEmailAddress(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const angleMatch = trimmed.match(/<([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)>/);
  if (angleMatch?.[1]) return angleMatch[1].trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return trimmed;
  return null;
}

function resolveBrevoSenderEmail(env: Env): string | null {
  const explicit = extractEmailAddress(env.BREVO_SENDER_EMAIL);
  if (explicit) return explicit;

  const fallback = extractEmailAddress(env.EMAIL_FROM ?? env.FROM_EMAIL);
  if (fallback && fallback.toLowerCase() !== 'onboarding@resend.dev') {
    return fallback;
  }
  return null;
}

const brevoProvider: EmailProviderAdapter = {
  mode: 'brevo',
  async deliver(email, env, fetchImpl) {
    const apiKey = env.BREVO_API_KEY?.trim();
    if (!apiKey) {
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg: 'BREVO_API_KEY secret is not configured',
      };
    }

    const senderEmail = resolveBrevoSenderEmail(env);
    if (!senderEmail) {
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg: 'Missing BREVO_SENDER_EMAIL secret (must match a verified Brevo sender)',
      };
    }

    const senderName = env.BREVO_SENDER_NAME?.trim() || 'UW Housing Alerts';
    const payload: Record<string, unknown> = {
      sender: { name: senderName, email: senderEmail },
      to: [{ email: email.recipientEmail }],
      subject: email.subject,
      htmlContent: email.htmlBody,
      textContent: email.textBody,
    };
    if (email.headers && Object.keys(email.headers).length > 0) {
      payload.headers = email.headers;
    }

    try {
      const res = await safeFetch('https://api.brevo.com/v3/smtp/email', {
        category: 'email',
        method: 'POST',
        headers: {
          'api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        timeoutMs: 12_000,
        maxBytes: 64_000,
        fetchImpl,
      });

      if (!res.ok) {
        return {
          deliveryStatus: 'failed',
          providerMessageId: null,
          errorMsg: `Brevo HTTP ${res.status}: ${res.text.slice(0, 240)}`,
        };
      }

      let messageId: string | null = null;
      try {
        const body = JSON.parse(res.text) as { messageId?: string };
        messageId = typeof body.messageId === 'string' ? body.messageId : null;
      } catch {
        // ignore JSON parse issues on non-JSON 2xx
      }

      return {
        deliveryStatus: 'sent',
        providerMessageId: messageId,
        errorMsg: null,
      };
    } catch (err) {
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg: err instanceof Error ? err.message.slice(0, 240) : 'Brevo delivery failed',
      };
    }
  },
};

const DEFAULT_CLOUDFLARE_FROM: CloudflareEmailAddress = {
  email: 'alerts@uw-housing.org',
  name: 'UW Housing Alerts',
};

function isDisallowedCloudflareSenderEmail(email: string): boolean {
  const lower = email.toLowerCase();
  return lower === 'onboarding@resend.dev' || lower.endsWith('@example.com');
}

export function parseCloudflareFromAddress(env: Env): string | CloudflareEmailAddress {
  const raw = (env.FROM_EMAIL ?? env.EMAIL_FROM ?? '').trim();
  if (!raw) return DEFAULT_CLOUDFLARE_FROM;

  const angleMatch = raw.match(/^(.*?)<([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)>$/);
  if (angleMatch?.[2]) {
    const email = angleMatch[2].trim();
    if (isDisallowedCloudflareSenderEmail(email)) {
      return DEFAULT_CLOUDFLARE_FROM;
    }
    const name = (angleMatch[1] ?? '').trim().replace(/^["']|["']$/g, '').trim();
    return name ? { email, name } : email;
  }

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    if (isDisallowedCloudflareSenderEmail(raw)) {
      return DEFAULT_CLOUDFLARE_FROM;
    }
    return raw;
  }

  return DEFAULT_CLOUDFLARE_FROM;
}

/**
 * Sanitizes custom email headers strictly per Cloudflare Email Service validation rules:
 * - Only allowlists List-Unsubscribe, List-Unsubscribe-Post, and X-* headers.
 * - Enforces that List-Unsubscribe contains only <https://...> or <mailto:...> URIs
 *   (stripping http:// URIs which trigger E_HEADER_VALUE_INVALID).
 * - Only emits List-Unsubscribe-Post: List-Unsubscribe=One-Click when an https://
 *   List-Unsubscribe URI is present.
 * - Returns undefined when no valid headers remain (omitting headers from payload).
 */
export function sanitizeCloudflareHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;

  const out: Record<string, string> = {};
  let hasHttpsUnsubscribe = false;
  let wantsOneClickPost = false;

  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.trim();
    const val = typeof rawVal === 'string' ? rawVal.replace(/[\r\n]+/g, ' ').trim() : '';
    if (!key || !val) continue;

    const lowerKey = key.toLowerCase();
    if (lowerKey === 'list-unsubscribe') {
      const tokens = val
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      const validUris: string[] = [];
      for (const tok of tokens) {
        const inner = tok.startsWith('<') && tok.endsWith('>') ? tok.slice(1, -1).trim() : tok;
        if (/^https:\/\/[^\s<>]+$/i.test(inner)) {
          validUris.push(`<${inner}>`);
          hasHttpsUnsubscribe = true;
        } else if (/^mailto:[^\s<>@]+@[^\s<>@]+$/i.test(inner)) {
          validUris.push(`<${inner}>`);
        }
      }
      if (validUris.length > 0) {
        out['List-Unsubscribe'] = validUris.join(', ');
      }
    } else if (lowerKey === 'list-unsubscribe-post') {
      if (val === 'List-Unsubscribe=One-Click') {
        wantsOneClickPost = true;
      }
    } else if (/^x-[a-z0-9-]+$/i.test(key)) {
      out[key] = val;
    }
  }

  if (wantsOneClickPost && hasHttpsUnsubscribe) {
    out['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

const cloudflareEmailProvider: EmailProviderAdapter = {
  mode: 'cloudflare',
  async deliver(email, env) {
    if (!env.EMAIL) {
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg:
          'Cloudflare send_email binding is not enabled yet (requires custom domain in wrangler.jsonc)',
      };
    }

    const payload: CloudflareEmailMessageBuilder = {
      from: parseCloudflareFromAddress(env),
      to: email.recipientEmail,
      subject: email.subject,
      html: email.htmlBody,
      text: email.textBody,
    };
    const sanitizedHeaders = sanitizeCloudflareHeaders(email.headers);
    if (sanitizedHeaders) {
      payload.headers = sanitizedHeaders;
    }

    try {
      const res = await env.EMAIL.send(payload);
      const realMessageId =
        res && typeof res === 'object' && typeof res.messageId === 'string' && res.messageId.trim()
          ? res.messageId.trim()
          : null;

      return {
        deliveryStatus: 'sent',
        providerMessageId: realMessageId ?? generateId('cfmail'),
        errorMsg: null,
      };
    } catch (err) {
      const cfCode =
        err &&
        typeof err === 'object' &&
        'code' in err &&
        typeof (err as { code?: unknown }).code === 'string' &&
        (err as { code: string }).code.trim()
          ? (err as { code: string }).code.trim()
          : null;
      const baseMsg = err instanceof Error ? err.message : 'Cloudflare Email send failed';
      const formatted = cfCode ? `[${cfCode}] ${baseMsg}` : baseMsg;
      return {
        deliveryStatus: 'failed',
        providerMessageId: null,
        errorMsg: formatted.slice(0, 240),
      };
    }
  },
};

function getProvider(mode: EmailProviderMode): EmailProviderAdapter {
  if (mode === 'brevo') return brevoProvider;
  if (mode === 'resend') return resendProvider;
  if (mode === 'cloudflare') return cloudflareEmailProvider;
  return outboxOnlyProvider;
}

/**
 * Dispatches an email via the active EmailProvider AND unconditionally archives
 * full rendered HTML, plain text, RFC 8058 headers, and delivery metadata into D1 `email_outbox_log`.
 */
export async function sendAndLogEmail(
  env: Env,
  email: OutgoingEmailInput,
  options: { fetchImpl?: typeof fetch; nowIso?: string } = {},
): Promise<EmailSendResult> {
  const mode = resolveEmailProviderMode(env);
  const provider = getProvider(mode);
  const outboxId = generateId('mail');
  const createdAt = options.nowIso ?? new Date().toISOString();

  const delivery = await provider.deliver(email, env, options.fetchImpl);

  await env.DB.prepare(
    `INSERT INTO email_outbox_log (
      id, user_id, recipient_email, email_type, subject,
      html_body, text_body, headers_json,
      match_count, held_back_count,
      delivery_mode, delivery_status, provider_message_id, error_msg, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      outboxId,
      email.userId,
      email.recipientEmail,
      email.emailType,
      email.subject,
      email.htmlBody,
      email.textBody,
      JSON.stringify(email.headers),
      email.matchCount ?? 0,
      email.heldBackCount ?? 0,
      mode,
      delivery.deliveryStatus,
      delivery.providerMessageId,
      delivery.errorMsg,
      createdAt,
    )
    .run();

  return {
    outboxId,
    deliveryMode: mode,
    deliveryStatus: delivery.deliveryStatus,
    providerMessageId: delivery.providerMessageId,
    errorMsg: delivery.errorMsg,
  };
}
