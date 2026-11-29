import type { CriteriaInput } from '../shared/schemas';
import type {
  EmailProviderMode,
  MutedBuilding,
  OutboxEmailDetail,
  OutboxEmailSummary,
  SavedCriteria,
  SourceHealthItem,
  UserStatus,
} from '../shared/types';

export interface AuthUser {
  id: string;
  email: string;
  status: UserStatus;
  digest_hour_pt?: number;
  staged_testing_enabled: boolean;
  staged_batch_size: number;
  staged_baseline_at: string | null;
}

export interface AppConfig {
  appName: string;
  emailProviderMode: EmailProviderMode;
  testControlsEnabled: boolean;
}

export interface MeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  criteria: SavedCriteria | null;
  mutedBuildings: MutedBuilding[];
  csrfToken: string | null;
  config: AppConfig;
}

export interface PreviewCount {
  totalMatches: number;
  exactCount: number;
  likelyCount: number;
  wholeUnitActiveTotal: number;
  perBedActiveTotal: number;
  alreadySentCount: number;
  remainingUnsentCount: number;
  initialBatchCount: number;
  heldBackAfterInitial: number;
  zeroMatchHint: string | null;
}

export interface MagicLinkResponse {
  ok: boolean;
  message: string;
  deliveryMode: EmailProviderMode;
  deliveryStatus: string;
  outboxId: string;
  devVerifyUrl?: string;
}

export interface CriteriaResponse {
  criteria: SavedCriteria;
  mutedBuildings: MutedBuilding[];
  preview: PreviewCount;
  user?: {
    status: UserStatus;
    staged_testing_enabled: boolean;
    staged_batch_size: number;
    staged_baseline_at: string | null;
  };
}

export interface UnmuteBuildingResponse {
  ok: boolean;
  mutedBuildingIds: string[];
  mutedBuildings: MutedBuilding[];
  preview: PreviewCount;
}

export interface TestStatusResponse {
  stagedTestingEnabled: boolean;
  stagedBatchSize: number;
  stagedBaselineAt: string | null;
  emailProviderMode: EmailProviderMode;
  outboxCount: number;
  lastScrapeAt: string | null;
  pool: PreviewCount;
}

export interface AlertActionResponse {
  ok: boolean;
  sent: boolean;
  reason?: string;
  outboxId?: string;
  batchNumber?: number;
  sentCount: number;
  heldBackCount: number;
  totalMatchingCount: number;
  sentListingIds: string[];
  deliveryMode?: string;
  deliveryStatus?: string;
  subject?: string;
  message: string;
}

export interface ScrapeSourceOutcome {
  sourceId: string;
  sourceName: string;
  status: 'ok' | 'warning' | 'anomaly_zero' | 'error';
  httpStatus: number | null;
  found: number;
  valid: number;
  newCount: number;
  updatedCount: number;
  quarantinedCount: number;
  durationMs: number;
  warnings: string[];
  error: string | null;
}

export interface RunScrapeResponse {
  ok: boolean;
  queued: string[];
  results: ScrapeSourceOutcome[];
}

export interface ResetAlertsResponse {
  ok: boolean;
  clearedNotifications: number;
  clearedOutbox: number;
  pool: PreviewCount;
}

export interface SourcesHealthResponse {
  sources: SourceHealthItem[];
  totals: {
    activeListings: number;
    wholeUnit: number;
    perBed: number;
  };
}

export interface OutboxListResponse {
  emails: OutboxEmailSummary[];
  emailProviderMode: EmailProviderMode;
}

export interface OutboxDetailResponse {
  email: OutboxEmailDetail;
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let inMemoryCsrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const match = document.cookie.match(/(?:^|;\s*)uw_csrf=([^;]+)/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function getCsrfToken(): string | null {
  return readCsrfCookie() ?? inMemoryCsrfToken;
}

async function apiFetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT';
    body?: unknown;
    signal?: AbortSignal;
    skipUnauthorizedRedirect?: boolean;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (method === 'POST' || method === 'PUT') {
    const csrf = getCsrfToken();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const res = await fetch(path, {
    method,
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  if (res.status === 401 && !options.skipUnauthorizedRedirect) {
    setCsrfToken(null);
    unauthorizedHandler?.();
    throw new ApiError(401, 'Session expired. Please sign in again.');
  }

  let data: unknown = null;
  const contentType = res.headers.get('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, errMsg);
  }

  return data as T;
}

/**
 * Validates that a devVerifyUrl is a strict same-origin `/api/auth/verify` URL
 * before rendering it as a clickable link.
 */
export function getSafeSameOriginVerifyUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.pathname !== '/api/auth/verify') return null;
    if (!parsed.searchParams.get('token')) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

/**
 * Masks an email address for UI labels (PII hygiene: avoids surfacing full email strings in chrome).
 */
export function maskEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const api = {
  getMe: () => apiFetch<MeResponse>('/api/me', { skipUnauthorizedRedirect: true }),

  requestMagicLink: (email: string) =>
    apiFetch<MagicLinkResponse>('/api/auth/magic-link', {
      method: 'POST',
      body: { email },
      skipUnauthorizedRedirect: true,
    }),

  logout: () =>
    apiFetch<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  resumeAccount: () =>
    apiFetch<{ ok: boolean; status: UserStatus }>('/api/account/resume', {
      method: 'POST',
    }),

  getCriteria: () => apiFetch<CriteriaResponse>('/api/criteria'),

  saveCriteria: (input: CriteriaInput) =>
    apiFetch<{
      ok: boolean;
      criteria: SavedCriteria;
      mutedBuildings: MutedBuilding[];
      preview: PreviewCount;
    }>('/api/criteria', {
      method: 'PUT',
      body: input,
    }),

  unmuteBuilding: (buildingId: string) =>
    apiFetch<UnmuteBuildingResponse>('/api/unmute-building', {
      method: 'POST',
      body: { buildingId },
    }),

  previewCriteriaCount: (input: CriteriaInput, signal?: AbortSignal) =>
    apiFetch<{ preview: PreviewCount }>('/api/criteria/preview-count', {
      method: 'POST',
      body: input,
      signal,
    }),

  getTestStatus: () => apiFetch<TestStatusResponse>('/api/test/status'),

  updateTestSettings: (settings: {
    staged_testing_enabled?: boolean;
    staged_batch_size?: number;
  }) =>
    apiFetch<{
      ok: boolean;
      stagedTestingEnabled: boolean;
      stagedBatchSize: number;
      pool: PreviewCount;
    }>('/api/test/settings', {
      method: 'POST',
      body: settings,
    }),

  sendInitialAlert: (batchSize?: number) =>
    apiFetch<AlertActionResponse>('/api/test/send-initial-alert', {
      method: 'POST',
      body: batchSize !== undefined ? { batchSize } : {},
    }),

  simulateNewListings: (batchSize?: number) =>
    apiFetch<AlertActionResponse>('/api/test/simulate-new-listings', {
      method: 'POST',
      body: batchSize !== undefined ? { batchSize } : {},
    }),

  runScrape: (options: { sourceId?: string; mode?: 'inline' | 'queue' } = { mode: 'inline' }) =>
    apiFetch<RunScrapeResponse>('/api/test/run-scrape', {
      method: 'POST',
      body: { mode: 'inline', ...options },
    }),

  resetAlerts: (clearOutbox = false) =>
    apiFetch<ResetAlertsResponse>('/api/test/reset-alerts', {
      method: 'POST',
      body: { clearOutbox },
    }),

  getSourcesHealth: () => apiFetch<SourcesHealthResponse>('/api/sources/health'),

  getOutbox: () => apiFetch<OutboxListResponse>('/api/outbox'),

  getOutboxDetail: (id: string) =>
    apiFetch<OutboxDetailResponse>(`/api/outbox/${encodeURIComponent(id)}`),
};
