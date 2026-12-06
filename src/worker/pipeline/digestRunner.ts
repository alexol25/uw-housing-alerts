import type {
  CampusAnchorId,
  EmailType,
  HousingType,
  ListingWithBuilding,
  MicroZone,
  SavedCriteria,
  UserRecord,
} from '../../shared/types';
import { generateId, sha256Hex, signActionToken } from '../crypto';
import { type Env, isTestAlertsAllowed, resolveAppSecret } from '../env';
import { sendAndLogEmail } from '../email/provider';
import { renderDigestEmail } from '../email/template';
import { computeZeroMatchHint, matchListingsForCriteria } from './matcher';

interface RawCriteriaRow {
  id: string;
  user_id: string;
  active: number;
  campus_anchor: string;
  max_distance_miles: number;
  excluded_micro_zones_json: string;
  pricing_mode: 'whole_unit' | 'per_bed';
  min_rent: number | null;
  max_rent: number | null;
  max_rent_per_bed: number | null;
  housing_types_json: string;
  move_in_earliest: string | null;
  move_in_latest: string | null;
  move_in_buffer_days: number;
  req_laundry: 'any' | 'in_building' | 'in_unit';
  req_cats_ok: number;
  req_dogs_ok: number;
  req_furnished: 'any' | 'required' | 'unfurnished_only';
  include_mfte: number;
  include_call_for_price: number;
  strict_mode: number;
  muted_building_ids_json: string;
  excluded_keywords_json: string;
  updated_at: string;
}

function safeParseArray<T>(json: string | null | undefined, fallback: T[]): T[] {
  if (!json) return fallback;
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

export function hydrateCriteriaRow(row: RawCriteriaRow): SavedCriteria {
  return {
    id: row.id,
    user_id: row.user_id,
    active: row.active === 1,
    campus_anchor: (row.campus_anchor as CampusAnchorId) || 'red_square',
    max_distance_miles: row.max_distance_miles,
    excluded_micro_zones: safeParseArray<MicroZone>(row.excluded_micro_zones_json, []),
    pricing_mode: row.pricing_mode,
    min_rent: row.min_rent,
    max_rent: row.max_rent,
    max_rent_per_bed: row.max_rent_per_bed,
    housing_types: safeParseArray<HousingType>(row.housing_types_json, ['studio', '1br', '2br']),
    move_in_earliest: row.move_in_earliest,
    move_in_latest: row.move_in_latest,
    move_in_buffer_days: row.move_in_buffer_days,
    req_laundry: row.req_laundry,
    req_cats_ok: row.req_cats_ok === 1,
    req_dogs_ok: row.req_dogs_ok === 1,
    req_furnished: row.req_furnished,
    include_mfte: row.include_mfte === 1,
    include_call_for_price: row.include_call_for_price === 1,
    strict_mode: row.strict_mode === 1,
    muted_building_ids: safeParseArray<string>(row.muted_building_ids_json, []),
    excluded_keywords: safeParseArray<string>(row.excluded_keywords_json, []),
    updated_at: row.updated_at,
  };
}

export async function loadUserCriteria(
  db: D1Database,
  userId: string,
): Promise<SavedCriteria | null> {
  const row = await db
    .prepare('SELECT * FROM saved_criteria WHERE user_id = ?')
    .bind(userId)
    .first<RawCriteriaRow>();
  return row ? hydrateCriteriaRow(row) : null;
}

export async function loadActiveListingsWithBuildings(
  db: D1Database,
): Promise<ListingWithBuilding[]> {
  const res = await db
    .prepare(
      `SELECT
        cl.*,
        b.building_name,
        b.normalized_address,
        b.lat,
        b.lng,
        b.micro_zone,
        b.crosses_i5,
        b.crosses_water,
        b.dist_red_square_mi,
        b.walk_mins_est,
        s.name AS source_name
       FROM canonical_listings cl
       JOIN buildings b ON cl.building_id = b.id
       LEFT JOIN sources s ON cl.primary_source_id = s.id
       WHERE cl.status = 'active'`,
    )
    .all<ListingWithBuilding>();
  return res.results;
}

export async function loadNotifiedListingIds(
  db: D1Database,
  userId: string,
  criteriaId: string,
): Promise<Set<string>> {
  const res = await db
    .prepare(
      `SELECT canonical_listing_id
       FROM notifications_sent
       WHERE user_id = ? AND criteria_id = ?`,
    )
    .bind(userId, criteriaId)
    .all<{ canonical_listing_id: string }>();
  return new Set(res.results.map((r) => r.canonical_listing_id));
}

export interface PreviewCountResult {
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

export async function computeCriteriaPreview(
  db: D1Database,
  criteria: SavedCriteria,
  user: Pick<UserRecord, 'id' | 'staged_testing_enabled' | 'staged_batch_size'>,
): Promise<PreviewCountResult> {
  const allActive = await loadActiveListingsWithBuildings(db);
  const wholeUnitActiveTotal = allActive.filter((l) => l.pricing_basis === 'whole_unit').length;
  const perBedActiveTotal = allActive.filter((l) => l.pricing_basis === 'per_bed').length;

  const matches = matchListingsForCriteria(allActive, criteria);
  const exactCount = matches.filter((m) => m.tier === 'exact').length;
  const likelyCount = matches.length - exactCount;

  const notifiedIds = await loadNotifiedListingIds(db, user.id, criteria.id);
  const alreadySentCount = matches.filter((m) => notifiedIds.has(m.listing.id)).length;
  const remainingUnsentCount = Math.max(0, matches.length - alreadySentCount);

  const batchCap = user.staged_testing_enabled ? Math.max(1, user.staged_batch_size) : 15;
  const initialBatchCount = Math.min(remainingUnsentCount, batchCap);
  const heldBackAfterInitial = Math.max(0, remainingUnsentCount - initialBatchCount);

  const zeroMatchHint =
    matches.length === 0 ? computeZeroMatchHint(allActive, criteria) : null;

  return {
    totalMatches: matches.length,
    exactCount,
    likelyCount,
    wholeUnitActiveTotal,
    perBedActiveTotal,
    alreadySentCount,
    remainingUnsentCount,
    initialBatchCount,
    heldBackAfterInitial,
    zeroMatchHint,
  };
}

export type AlertDispatchMode = 'initial' | 'simulate' | 'daily_cron';

export interface AlertDispatchResult {
  sent: boolean;
  reason?: 'zero_new_matches' | 'already_initialized' | 'user_not_active' | 'criteria_inactive';
  outboxId?: string;
  batchNumber?: number;
  sentCount: number;
  heldBackCount: number;
  totalMatchingCount: number;
  sentListingIds: string[];
  deliveryMode?: string;
  deliveryStatus?: string;
  subject?: string;
}

export async function dispatchAlertForUser(
  env: Env,
  user: UserRecord,
  criteria: SavedCriteria,
  options: {
    mode: AlertDispatchMode;
    baseUrl: string;
    batchSizeOverride?: number;
    fetchImpl?: typeof fetch;
    nowIso?: string;
  },
): Promise<AlertDispatchResult> {
  const nowIso = options.nowIso ?? new Date().toISOString();

  if (user.status === 'unsubscribed' || (options.mode === 'daily_cron' && user.status !== 'active')) {
    return {
      sent: false,
      reason: 'user_not_active',
      sentCount: 0,
      heldBackCount: 0,
      totalMatchingCount: 0,
      sentListingIds: [],
    };
  }
  if (!criteria.active) {
    return {
      sent: false,
      reason: 'criteria_inactive',
      sentCount: 0,
      heldBackCount: 0,
      totalMatchingCount: 0,
      sentListingIds: [],
    };
  }

  const allActive = await loadActiveListingsWithBuildings(env.DB);
  const notifiedIds = await loadNotifiedListingIds(env.DB, user.id, criteria.id);
  const allMatches = matchListingsForCriteria(allActive, criteria);

  let unsentMatches = allMatches.filter((m) => !notifiedIds.has(m.listing.id));

  // Only users on the Test Alerts allowlist participate in staged testing mode.
  // Normal users always receive standard daily digests (up to 15 new matches) without being trapped in a staged pool.
  const isStagedUser =
    user.staged_testing_enabled === 1 && isTestAlertsAllowed(env, user.email);

  // In daily cron mode, if allowlisted test user has staged_testing_enabled, only include listings
  // newly discovered AFTER staged_baseline_at so overnight cron never dumps held-back test matches!
  if (options.mode === 'daily_cron' && isStagedUser) {
    if (user.staged_baseline_at) {
      unsentMatches = unsentMatches.filter(
        (m) => m.listing.first_seen_at > user.staged_baseline_at!,
      );
    } else {
      // Never initialized staged baseline yet: cap to staged_batch_size
      unsentMatches = unsentMatches.slice(0, Math.max(1, user.staged_batch_size));
    }
  }

  // Zero-Match Rule: suppress email cleanly when 0 new matches remain
  if (unsentMatches.length === 0) {
    return {
      sent: false,
      reason: 'zero_new_matches',
      sentCount: 0,
      heldBackCount: 0,
      totalMatchingCount: allMatches.length,
      sentListingIds: [],
    };
  }

  const batchCap =
    options.mode === 'initial' || options.mode === 'simulate'
      ? Math.max(1, options.batchSizeOverride ?? user.staged_batch_size ?? 3)
      : isStagedUser
        ? Math.max(1, user.staged_batch_size ?? 3)
        : 15;

  const selected = unsentMatches.slice(0, batchCap);
  const heldBackCount = Math.max(0, unsentMatches.length - selected.length);

  // Determine next batch number
  const maxBatchRow = await env.DB.prepare(
    `SELECT COALESCE(MAX(batch_number), 0) AS max_batch
     FROM notifications_sent
     WHERE user_id = ? AND criteria_id = ?`,
  )
    .bind(user.id, criteria.id)
    .first<{ max_batch: number }>();
  const batchNumber = (maxBatchRow?.max_batch ?? 0) + 1;

  // Build HMAC-signed action URLs
  const secret = resolveAppSecret(env);
  const cleanBase = options.baseUrl.replace(/\/$/, '');
  const [unsubToken, pauseToken] = await Promise.all([
    signActionToken({ act: 'unsubscribe', uid: user.id }, secret),
    signActionToken({ act: 'pause', uid: user.id }, secret),
  ]);

  const muteUrlByBuildingId: Record<string, string> = {};
  const uniqueBuildingIds = [...new Set(selected.map((m) => m.listing.building_id))];
  for (const bid of uniqueBuildingIds) {
    const muteTok = await signActionToken({ act: 'mute_building', uid: user.id, bid }, secret);
    muteUrlByBuildingId[bid] = `${cleanBase}/api/mute-building?token=${encodeURIComponent(muteTok)}`;
  }

  const emailType: EmailType =
    options.mode === 'initial'
      ? 'initial_alert'
      : options.mode === 'simulate'
        ? 'simulated_alert'
        : 'daily_digest';

  const modeLabel =
    options.mode === 'initial'
      ? 'Initial Alert'
      : options.mode === 'simulate'
        ? 'New Properties Found (Simulated)'
        : 'Daily Digest';

  const rendered = renderDigestEmail({
    appName: env.APP_NAME || 'UW Seattle Housing Alert',
    modeLabel,
    matches: selected,
    heldBackCount,
    criteria,
    unsubscribeUrl: `${cleanBase}/api/unsubscribe?token=${encodeURIComponent(unsubToken)}`,
    pauseUrl: `${cleanBase}/api/pause?token=${encodeURIComponent(pauseToken)}`,
    muteUrlByBuildingId,
    manageUrl: cleanBase,
  });

  const emailResult = await sendAndLogEmail(
    env,
    {
      userId: user.id,
      recipientEmail: user.email,
      emailType,
      subject: rendered.subject,
      htmlBody: rendered.html,
      textBody: rendered.text,
      headers: rendered.headers,
      matchCount: selected.length,
      heldBackCount,
    },
    { fetchImpl: options.fetchImpl, nowIso },
  );

  // Idempotent INSERT OR IGNORE into notifications_sent
  const triggerType = options.mode === 'simulate' ? 'simulated_new' : 'new_listing';
  for (const m of selected) {
    const idempKey = await sha256Hex(
      `${user.id}:${criteria.id}:${m.listing.id}:notified`,
    );
    await env.DB.prepare(
      `INSERT OR IGNORE INTO notifications_sent (
        id, user_id, criteria_id, canonical_listing_id, outbox_id,
        trigger_type, match_tier, batch_number, notified_rent_min, idempotency_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        generateId('ntf'),
        user.id,
        criteria.id,
        m.listing.id,
        emailResult.outboxId,
        triggerType,
        m.tier,
        batchNumber,
        m.effectiveRent,
        idempKey,
        nowIso,
      )
      .run();
  }

  // Record staged_baseline_at on initial alert (or first cron staged alert for allowlisted test users)
  if (options.mode === 'initial' || (!user.staged_baseline_at && isStagedUser)) {
    await env.DB.prepare(
      `UPDATE users SET staged_baseline_at = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(nowIso, nowIso, user.id)
      .run();
  }

  return {
    sent: true,
    outboxId: emailResult.outboxId,
    batchNumber,
    sentCount: selected.length,
    heldBackCount,
    totalMatchingCount: allMatches.length,
    sentListingIds: selected.map((m) => m.listing.id),
    deliveryMode: emailResult.deliveryMode,
    deliveryStatus: emailResult.deliveryStatus,
    subject: rendered.subject,
  };
}

/**
 * Daily 8:00 AM PT cron digest runner with >5x email-blast circuit breaker.
 */
export async function runDailyDigestForAllUsers(
  env: Env,
  baseUrl: string,
  options: { fetchImpl?: typeof fetch; nowIso?: string } = {},
): Promise<{
  processedUsers: number;
  emailsSent: number;
  blastGuardTriggered: boolean;
}> {
  const usersRes = await env.DB.prepare(
    `SELECT * FROM users WHERE status = 'active' ORDER BY created_at ASC`,
  ).all<UserRecord>();

  const users = usersRes.results;
  if (users.length === 0) {
    return { processedUsers: 0, emailsSent: 0, blastGuardTriggered: false };
  }

  // >5x blast guard: compute average daily digest volume over last 7 days
  const histRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt
     FROM email_outbox_log
     WHERE email_type = 'daily_digest'
       AND created_at >= datetime('now', '-7 days')`,
  ).first<{ cnt: number }>();

  const avgDaily = Math.max(10, Math.ceil((histRow?.cnt ?? 0) / 7));
  const maxAllowedThisRun = avgDaily * 5;

  let emailsSent = 0;
  let blastGuardTriggered = false;

  for (const user of users) {
    if (emailsSent >= maxAllowedThisRun) {
      blastGuardTriggered = true;
      console.error(
        `[circuit-breaker] Daily digest blast guard triggered at ${emailsSent} emails (5x threshold: ${maxAllowedThisRun})`,
      );
      break;
    }

    const criteria = await loadUserCriteria(env.DB, user.id);
    if (!criteria || !criteria.active) continue;

    const outcome = await dispatchAlertForUser(env, user, criteria, {
      mode: 'daily_cron',
      baseUrl,
      fetchImpl: options.fetchImpl,
      nowIso: options.nowIso,
    });
    if (outcome.sent) emailsSent += 1;
  }

  return {
    processedUsers: users.length,
    emailsSent,
    blastGuardTriggered,
  };
}
