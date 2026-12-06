import { Hono } from 'hono';
import { criteriaInputSchema } from '../../shared/schemas';
import type { SavedCriteria } from '../../shared/types';
import { type Env, isTestAlertsAllowed } from '../env';
import { computeCriteriaPreview } from '../pipeline/digestRunner';
import {
  type AppVariables,
  ensureUserCriteria,
  requireAuth,
  requireCsrf,
  resolveMutedBuildings,
} from './session';

export function createCriteriaRoutes() {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

  app.use('*', requireAuth);

  // GET /api/criteria
  app.get('/', async (c) => {
    const user = c.get('user')!;
    const canTest = isTestAlertsAllowed(c.env, user.email);
    const effectiveStaged = canTest ? user.staged_testing_enabled : 0;
    const criteria = await ensureUserCriteria(c.env.DB, user.id);
    const [preview, mutedBuildings] = await Promise.all([
      computeCriteriaPreview(c.env.DB, criteria, {
        id: user.id,
        staged_testing_enabled: effectiveStaged,
        staged_batch_size: user.staged_batch_size,
      }),
      resolveMutedBuildings(c.env.DB, criteria.muted_building_ids),
    ]);
    return c.json({
      criteria,
      mutedBuildings,
      preview,
      user: {
        status: user.status,
        staged_testing_enabled: effectiveStaged === 1,
        staged_batch_size: user.staged_batch_size,
        staged_baseline_at: user.staged_baseline_at,
      },
    });
  });

  // PUT /api/criteria
  app.put('/', requireCsrf, async (c) => {
    const user = c.get('user')!;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = criteriaInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? 'Invalid criteria input',
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const existing = await ensureUserCriteria(c.env.DB, user.id);
    const d = parsed.data;
    const nowIso = new Date().toISOString();
    const mutedIds = [...new Set(d.muted_building_ids ?? existing.muted_building_ids)];

    await c.env.DB.prepare(
      `UPDATE saved_criteria SET
        active = ?,
        campus_anchor = ?,
        max_distance_miles = ?,
        excluded_micro_zones_json = ?,
        pricing_mode = ?,
        min_rent = ?,
        max_rent = ?,
        max_rent_per_bed = ?,
        housing_types_json = ?,
        move_in_earliest = ?,
        move_in_latest = ?,
        move_in_buffer_days = ?,
        req_laundry = ?,
        req_cats_ok = ?,
        req_dogs_ok = ?,
        req_furnished = ?,
        include_mfte = ?,
        include_call_for_price = ?,
        strict_mode = ?,
        muted_building_ids_json = ?,
        excluded_keywords_json = ?,
        updated_at = ?
       WHERE user_id = ?`,
    )
      .bind(
        d.active ? 1 : 0,
        d.campus_anchor,
        d.max_distance_miles,
        JSON.stringify(d.excluded_micro_zones),
        d.pricing_mode,
        d.min_rent,
        d.max_rent,
        d.max_rent_per_bed,
        JSON.stringify(d.housing_types),
        d.move_in_earliest,
        d.move_in_latest,
        d.move_in_buffer_days,
        d.req_laundry,
        d.req_cats_ok ? 1 : 0,
        d.req_dogs_ok ? 1 : 0,
        d.req_furnished,
        d.include_mfte ? 1 : 0,
        d.include_call_for_price ? 1 : 0,
        d.strict_mode ? 1 : 0,
        JSON.stringify(mutedIds),
        JSON.stringify(d.excluded_keywords),
        nowIso,
        user.id,
      )
      .run();

    const canTest = isTestAlertsAllowed(c.env, user.email);
    let stagedEnabled = canTest ? user.staged_testing_enabled : 0;
    let stagedBatchSize = user.staged_batch_size;
    if (canTest && (d.staged_testing_enabled !== undefined || d.staged_batch_size !== undefined)) {
      stagedEnabled =
        d.staged_testing_enabled !== undefined
          ? d.staged_testing_enabled
            ? 1
            : 0
          : user.staged_testing_enabled;
      stagedBatchSize = d.staged_batch_size ?? user.staged_batch_size;
      await c.env.DB.prepare(
        `UPDATE users SET staged_testing_enabled = ?, staged_batch_size = ?, updated_at = ? WHERE id = ?`,
      )
        .bind(stagedEnabled, stagedBatchSize, nowIso, user.id)
        .run();
    }

    const updated = await ensureUserCriteria(c.env.DB, user.id);
    const [preview, mutedBuildings] = await Promise.all([
      computeCriteriaPreview(c.env.DB, updated, {
        id: user.id,
        staged_testing_enabled: stagedEnabled,
        staged_batch_size: stagedBatchSize,
      }),
      resolveMutedBuildings(c.env.DB, updated.muted_building_ids),
    ]);

    return c.json({
      ok: true,
      criteria: updated,
      mutedBuildings,
      preview,
    });
  });

  // POST /api/criteria/preview-count — Live count-only preview (no public browse feed)
  app.post('/preview-count', requireCsrf, async (c) => {
    const user = c.get('user')!;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = criteriaInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid criteria input' },
        400,
      );
    }

    const existing = await ensureUserCriteria(c.env.DB, user.id);
    const d = parsed.data;
    const candidate: SavedCriteria = {
      id: existing.id,
      user_id: user.id,
      active: d.active,
      campus_anchor: d.campus_anchor,
      max_distance_miles: d.max_distance_miles,
      excluded_micro_zones: d.excluded_micro_zones,
      pricing_mode: d.pricing_mode,
      min_rent: d.min_rent,
      max_rent: d.max_rent,
      max_rent_per_bed: d.max_rent_per_bed,
      housing_types: d.housing_types,
      move_in_earliest: d.move_in_earliest,
      move_in_latest: d.move_in_latest,
      move_in_buffer_days: d.move_in_buffer_days,
      req_laundry: d.req_laundry,
      req_cats_ok: d.req_cats_ok,
      req_dogs_ok: d.req_dogs_ok,
      req_furnished: d.req_furnished,
      include_mfte: d.include_mfte,
      include_call_for_price: d.include_call_for_price,
      strict_mode: d.strict_mode,
      muted_building_ids: d.muted_building_ids ?? existing.muted_building_ids,
      excluded_keywords: d.excluded_keywords,
      updated_at: existing.updated_at,
    };

    const canTest = isTestAlertsAllowed(c.env, user.email);
    const preview = await computeCriteriaPreview(c.env.DB, candidate, {
      id: user.id,
      staged_testing_enabled: canTest
        ? d.staged_testing_enabled !== undefined
          ? d.staged_testing_enabled
            ? 1
            : 0
          : user.staged_testing_enabled
        : 0,
      staged_batch_size: canTest
        ? (d.staged_batch_size ?? user.staged_batch_size)
        : user.staged_batch_size,
    });

    return c.json({ preview });
  });

  return app;
}
