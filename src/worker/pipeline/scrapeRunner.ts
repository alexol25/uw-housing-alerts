import { scrapedListingSchema } from '../../shared/schemas';
import type { SourceRecord } from '../../shared/types';
import { getSourceAdapter } from '../adapters/registry';
import { reconcileStaleListings, upsertCanonicalListing } from './dedup';
import { resolveOrCreateBuilding } from './geocode';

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

export interface RunScrapeOptions {
  fetchImpl?: typeof fetch;
  allowRemoteGeocode?: boolean;
  maxRemoteGeocodes?: number;
  politeDelayMs?: number;
  now?: Date;
}

const MAX_ERROR_SNIPPET_BYTES = 16_000;

export async function runSingleSourceScrape(
  db: D1Database,
  sourceId: string,
  options: RunScrapeOptions = {},
): Promise<ScrapeSourceOutcome> {
  const startedAtDate = options.now ?? new Date();
  const startedAtIso = startedAtDate.toISOString();
  const t0 = Date.now();

  const source = await db
    .prepare('SELECT * FROM sources WHERE id = ?')
    .bind(sourceId)
    .first<SourceRecord>();

  if (!source) {
    throw new Error(`Unknown source_id: ${sourceId}`);
  }

  let configObj: Record<string, unknown> = {};
  let cursorObj: Record<string, unknown> | null = null;
  try {
    configObj = JSON.parse(source.config_json || '{}') as Record<string, unknown>;
  } catch {
    configObj = {};
  }
  try {
    cursorObj = source.cursor_json
      ? (JSON.parse(source.cursor_json) as Record<string, unknown>)
      : null;
  } catch {
    cursorObj = null;
  }

  const adapter = getSourceAdapter(source.adapter_type);

  try {
    const result = await adapter.fetchAndParse(
      {
        sourceId: source.id,
        adapterType: source.adapter_type,
        baseUrl: source.base_url,
        config: configObj,
        cursor: cursorObj,
      },
      {
        fetchImpl: options.fetchImpl,
        now: startedAtDate,
        politeDelayMs: options.politeDelayMs,
      },
    );

    const warnings = [...result.warnings];
    let validCount = 0;
    let quarantinedCount = 0;
    let newCount = 0;
    let updatedCount = 0;
    const seenCanonicalIds = new Set<string>();
    const maxRemoteGeocodes = options.maxRemoteGeocodes ?? 10;
    const remoteGeocodeBudget = { remaining: maxRemoteGeocodes, deferred: 0 };

    for (const rawItem of result.listings) {
      const checked = scrapedListingSchema.safeParse(rawItem);
      if (!checked.success) {
        quarantinedCount += 1;
        warnings.push(
          `Quarantined ${rawItem.externalId}: ${checked.error.issues[0]?.message ?? 'invalid'}`,
        );
        continue;
      }

      const prevDeferred = remoteGeocodeBudget.deferred;
      const building = await resolveOrCreateBuilding(
        db,
        {
          address: checked.data.address,
          buildingId: checked.data.buildingId,
          buildingName: checked.data.buildingName,
          lat: checked.data.lat,
          lng: checked.data.lng,
        },
        {
          fetchImpl: options.fetchImpl,
          allowRemoteGeocode: options.allowRemoteGeocode,
          remoteGeocodeBudget,
        },
      );

      if (!building) {
        if (remoteGeocodeBudget.deferred > prevDeferred) {
          // Deferred by per-run remote geocode cap — will be cached on subsequent run
          continue;
        }
        quarantinedCount += 1;
        warnings.push(`Could not geocode building for ${checked.data.externalId}`);
        continue;
      }

      // Enforce UW 1.5-mile hard ceiling on newly geocoded buildings so far-away PM listings don't pollute D1
      const maxDistConfig =
        typeof configObj.maxDistanceMiles === 'number' ? configObj.maxDistanceMiles : 1.5;
      if (building.dist_red_square_mi > maxDistConfig) {
        continue;
      }

      validCount += 1;
      const upsert = await upsertCanonicalListing(
        db,
        source,
        building,
        checked.data,
        startedAtIso,
      );
      seenCanonicalIds.add(upsert.canonicalId);
      if (upsert.action === 'inserted') newCount += 1;
      else updatedCount += 1;
    }

    if (remoteGeocodeBudget.deferred > 0) {
      warnings.push(
        `Deferred ${remoteGeocodeBudget.deferred} uncached address(es) after reaching per-run geocode cap (${maxRemoteGeocodes}); remaining addresses will cache on the next run.`,
      );
    }

    const isPartialRun = Boolean(result.partialSweep) || remoteGeocodeBudget.deferred > 0;

    // Circuit breaker: Zero-Result Anomaly Detection
    const prevValid = source.last_valid_count ?? 0;
    const isZeroAnomaly =
      !isPartialRun && prevValid >= 3 && validCount === 0;

    const runHealthy = !isZeroAnomaly;
    if (!isPartialRun) {
      await reconcileStaleListings(db, source.id, seenCanonicalIds, runHealthy);
    }

    const status: ScrapeSourceOutcome['status'] = isZeroAnomaly
      ? 'anomaly_zero'
      : warnings.length > 0
        ? 'warning'
        : 'ok';

    const durationMs = Math.max(1, Date.now() - t0);
    const nextZeroRuns = validCount === 0 ? source.consecutive_zero_runs + 1 : 0;
    const nextCursorJson = result.nextCursor
      ? JSON.stringify(result.nextCursor)
      : source.cursor_json;
    const errorSnippet =
      warnings.length > 0 ? warnings.join('\n').slice(0, MAX_ERROR_SNIPPET_BYTES) : null;

    await db
      .prepare(
        `UPDATE sources SET
          last_run_at = ?,
          last_success_at = CASE WHEN ? THEN ? ELSE last_success_at END,
          last_valid_count = CASE WHEN ? THEN ? ELSE last_valid_count END,
          consecutive_failures = 0,
          consecutive_zero_runs = ?,
          cursor_json = ?
         WHERE id = ?`,
      )
      .bind(
        startedAtIso,
        runHealthy ? 1 : 0,
        startedAtIso,
        runHealthy && !isPartialRun ? 1 : 0,
        validCount,
        nextZeroRuns,
        nextCursorJson,
        source.id,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO scrape_runs (
          source_id, started_at, duration_ms, status, http_status,
          raw_count, valid_count, new_count, updated_count, quarantined_count, error_snippet
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        source.id,
        startedAtIso,
        durationMs,
        status,
        result.httpStatus,
        result.rawCount,
        validCount,
        newCount,
        updatedCount,
        quarantinedCount,
        errorSnippet,
      )
      .run();

    return {
      sourceId: source.id,
      sourceName: source.name,
      status,
      httpStatus: result.httpStatus,
      found: result.rawCount,
      valid: validCount,
      newCount,
      updatedCount,
      quarantinedCount,
      durationMs,
      warnings,
      error: isZeroAnomaly
        ? `Zero-result anomaly: previous run had ${prevValid} valid listings; active listings frozen.`
        : null,
    };
  } catch (err) {
    const durationMs = Math.max(1, Date.now() - t0);
    const errMsg = (err instanceof Error ? err.message : 'Scrape failed').slice(
      0,
      MAX_ERROR_SNIPPET_BYTES,
    );

    // Freeze active listings on error (do NOT mark stale)
    await reconcileStaleListings(db, source.id, new Set(), false);

    await db
      .prepare(
        `UPDATE sources SET
          last_run_at = ?,
          consecutive_failures = consecutive_failures + 1
         WHERE id = ?`,
      )
      .bind(startedAtIso, source.id)
      .run();

    await db
      .prepare(
        `INSERT INTO scrape_runs (
          source_id, started_at, duration_ms, status, http_status,
          raw_count, valid_count, new_count, updated_count, quarantined_count, error_snippet
        ) VALUES (?, ?, ?, 'error', NULL, 0, 0, 0, 0, 0, ?)`,
      )
      .bind(source.id, startedAtIso, durationMs, errMsg)
      .run();

    return {
      sourceId: source.id,
      sourceName: source.name,
      status: 'error',
      httpStatus: null,
      found: 0,
      valid: 0,
      newCount: 0,
      updatedCount: 0,
      quarantinedCount: 0,
      durationMs,
      warnings: [],
      error: errMsg,
    };
  }
}

export async function runAllEnabledSourcesScrape(
  db: D1Database,
  options: RunScrapeOptions = {},
): Promise<ScrapeSourceOutcome[]> {
  const sources = await db
    .prepare('SELECT id FROM sources WHERE enabled = 1 ORDER BY id ASC')
    .all<{ id: string }>();

  const outcomes: ScrapeSourceOutcome[] = [];
  for (const s of sources.results) {
    const outcome = await runSingleSourceScrape(db, s.id, options);
    outcomes.push(outcome);
  }
  return outcomes;
}
