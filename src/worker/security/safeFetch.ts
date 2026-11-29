/**
 * SSRF-protected fetch helper restricting outbound Worker requests strictly
 * to allowlisted UW housing sources, free public geocoders, and Resend API.
 * Enforces HTTPS, manual redirect validation against the allowlist, timeout,
 * and streaming response byte caps to prevent Worker memory exhaustion.
 */

export type FetchCategory = 'scrape' | 'geocode' | 'email';

const ALLOWED_SCRAPE_HOSTS = new Set<string>([
  'uwrents.com',
  'www.uwrents.com',
  'udistricthousing.appfolio.com',
  'cornellandassociates.appfolio.com',
  'arboreal.appfolio.com',
  'www.theoryudistrict.com',
  'theoryudistrict.com',
  'www.trailsidestudentliving.com',
  'trailsidestudentliving.com',
  'www.themseattle.com',
  'themseattle.com',
  'www.murielslanding.com',
  'murielslanding.com',
  'tripalink.com',
  'www.tripalink.com',
]);

const ALLOWED_GEOCODE_HOSTS = new Set<string>([
  'geocoding.geo.census.gov',
  'nominatim.openstreetmap.org',
]);

const ALLOWED_EMAIL_HOSTS = new Set<string>(['api.resend.com', 'api.brevo.com']);

const DEFAULT_USER_AGENT =
  'UWHousingAlertBot/1.0 (+https://uw-housing.wa-civic.workers.dev; student housing research)';

export function isUrlAllowed(url: string, category: FetchCategory): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (category === 'scrape') return ALLOWED_SCRAPE_HOSTS.has(host);
  if (category === 'geocode') return ALLOWED_GEOCODE_HOSTS.has(host);
  if (category === 'email') return ALLOWED_EMAIL_HOSTS.has(host);
  return false;
}

export interface SafeFetchOptions {
  category: FetchCategory;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  fetchImpl?: typeof fetch;
}

export interface SafeFetchResult {
  status: number;
  ok: boolean;
  url: string;
  text: string;
  headers: Headers;
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel('Response exceeded maximum byte limit');
        throw new Error(`Response body exceeded limit of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export async function safeFetch(
  initialUrl: string,
  options: SafeFetchOptions,
): Promise<SafeFetchResult> {
  const {
    category,
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 15_000,
    maxBytes = 6_000_000,
    maxRedirects = 3,
    fetchImpl = fetch,
  } = options;

  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isUrlAllowed(currentUrl, category)) {
      throw new Error(`Blocked disallowed ${category} URL host`);
    }

    // Respect Tripalink robots.txt Disallow: /_next/data/
    const parsedUrl = new URL(currentUrl);
    if (
      category === 'scrape' &&
      parsedUrl.hostname.endsWith('tripalink.com') &&
      parsedUrl.pathname.startsWith('/_next/data/')
    ) {
      throw new Error('Blocked by Tripalink robots.txt policy (/_next/data/)');
    }

    const reqHeaders = new Headers(headers);
    if (!reqHeaders.has('User-Agent')) {
      reqHeaders.set('User-Agent', DEFAULT_USER_AGENT);
    }
    if (!reqHeaders.has('Accept')) {
      reqHeaders.set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7');
    }
    if (!reqHeaders.has('Accept-Language')) {
      reqHeaders.set('Accept-Language', 'en-US,en;q=0.9');
    }

    const response = await fetchImpl(currentUrl, {
      method,
      headers: reqHeaders,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.has('location')
    ) {
      const location = response.headers.get('location')!;
      // Discard body before following redirect
      if (response.body) {
        await response.body.cancel().catch(() => {});
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isUrlAllowed(nextUrl, category)) {
        throw new Error(`Blocked redirect to disallowed ${category} host`);
      }
      currentUrl = nextUrl;
      continue;
    }

    const text = await readStreamWithLimit(response.body, maxBytes);
    return {
      status: response.status,
      ok: response.ok,
      url: currentUrl,
      text,
      headers: response.headers,
    };
  }

  throw new Error('Too many redirects');
}
