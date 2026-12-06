import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CriteriaInput } from '../../shared/schemas';
import type {
  CampusAnchorId,
  HousingType,
  MicroZone,
  MutedBuilding,
  PricingMode,
  SavedCriteria,
  UserStatus,
} from '../../shared/types';
import {
  UW_CAMPUS_ANCHORS,
  UW_MICRO_ZONES,
  getUwQuarterPresets,
} from '../../shared/uwGeo';
import { ApiError, type AuthUser, type PreviewCount, api } from '../api';

interface CriteriaTabProps {
  initialCriteria: SavedCriteria;
  mutedBuildings: MutedBuilding[];
  userStatus: UserStatus;
  testControlsEnabled?: boolean;
  onSaved: (
    criteria: SavedCriteria,
    preview: PreviewCount,
    mutedBuildings: MutedBuilding[],
  ) => void;
  onMutedBuildingsChange: (
    mutedBuildingIds: string[],
    mutedBuildings: MutedBuilding[],
  ) => void;
  onUserUpdated: (user: AuthUser) => void;
  onAccountDeleted: () => void;
}

const WHOLE_UNIT_TYPES: { id: HousingType; label: string }[] = [
  { id: 'micro_studio', label: 'Micro-studio' },
  { id: 'studio', label: 'Studio' },
  { id: '1br', label: '1 BR' },
  { id: '2br', label: '2 BR' },
  { id: '3br', label: '3 BR' },
  { id: '4br_plus', label: '4+ BR' },
  { id: 'house', label: 'House' },
];

const PER_BED_TYPES: { id: HousingType; label: string }[] = [
  { id: 'private_room_shared', label: 'Private room' },
  { id: 'micro_studio', label: 'Micro-studio' },
  { id: 'studio', label: 'Studio' },
  { id: '1br', label: '1 BR' },
  { id: '2br', label: '2 BR' },
  { id: '3br', label: '3 BR' },
  { id: '4br_plus', label: '4+ BR' },
];

const DISTANCE_OPTIONS = [0.25, 0.5, 0.75, 1.0];

const ANCHOR_ORDER: { id: CampusAnchorId; shortLabel: string }[] = [
  { id: 'red_square', shortLabel: 'Red Square (Central)' },
  { id: 'uw_medical_south', shortLabel: 'UW Medical Center' },
  { id: 'allen_center_cse', shortLabel: 'Allen Center (CSE)' },
  { id: 'udistrict_link', shortLabel: 'U District Link Station' },
  { id: 'west_campus_dorms', shortLabel: 'West Campus' },
];

const MICRO_ZONE_SHORT_LABELS: { id: MicroZone; label: string; barrier?: string }[] = [
  { id: 'west_campus', label: 'West Campus' },
  { id: 'u_district_ave', label: 'The Ave / U-District' },
  { id: 'north_of_45th', label: 'North of 45th' },
  { id: 'greek_row', label: 'Greek Row' },
  { id: 'u_village', label: 'U Village / 25th' },
  { id: 'ravenna', label: 'Ravenna' },
  { id: 'roosevelt', label: 'Roosevelt' },
  { id: 'wallingford_west_i5', label: 'Wallingford', barrier: 'I-5' },
  { id: 'montlake_south_water', label: 'Montlake', barrier: 'Bridge' },
  { id: 'eastlake_south_water', label: 'Eastlake', barrier: 'Bridge' },
  { id: 'other_seattle', label: 'Other Seattle' },
];

const PRESET_SHORT_LABELS: Record<string, string> = {
  now: 'Next 30d',
  winter: 'Winter',
  spring: 'Spring',
  summer: 'Summer',
  fall: 'Fall',
};

interface DraftCriteria {
  active: boolean;
  pricing_mode: PricingMode;
  min_rent: string;
  max_rent: string;
  max_rent_per_bed: string;
  housing_types: HousingType[];
  move_in_earliest: string | null;
  move_in_latest: string | null;
  move_in_buffer_days: number;
  campus_anchor: CampusAnchorId;
  max_distance_miles: number;
  excluded_micro_zones: MicroZone[];
  req_laundry: 'any' | 'in_building' | 'in_unit';
  req_cats_ok: boolean;
  req_dogs_ok: boolean;
  req_furnished: 'any' | 'required' | 'unfurnished_only';
  include_mfte: boolean;
  include_call_for_price: boolean;
  strict_mode: boolean;
  muted_building_ids: string[];
  excluded_keywords: string[];
}

function toDraft(c: SavedCriteria): DraftCriteria {
  return {
    active: c.active,
    pricing_mode: c.pricing_mode,
    min_rent: c.min_rent != null ? String(c.min_rent) : '',
    max_rent: c.max_rent != null ? String(c.max_rent) : '',
    max_rent_per_bed: c.max_rent_per_bed != null ? String(c.max_rent_per_bed) : '',
    housing_types: c.housing_types.length > 0 ? [...c.housing_types] : ['studio', '1br'],
    move_in_earliest: c.move_in_earliest,
    move_in_latest: c.move_in_latest,
    move_in_buffer_days: c.move_in_buffer_days,
    campus_anchor: c.campus_anchor,
    max_distance_miles: c.max_distance_miles,
    excluded_micro_zones: [...c.excluded_micro_zones],
    req_laundry: c.req_laundry,
    req_cats_ok: c.req_cats_ok,
    req_dogs_ok: c.req_dogs_ok,
    req_furnished: c.req_furnished,
    include_mfte: c.include_mfte,
    include_call_for_price: c.include_call_for_price,
    strict_mode: c.strict_mode,
    muted_building_ids: [...c.muted_building_ids],
    excluded_keywords: [...c.excluded_keywords],
  };
}

function parseOptionalInt(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}

function buildPayload(draft: DraftCriteria): { payload: CriteriaInput | null; validationError: string | null } {
  const minRent = parseOptionalInt(draft.min_rent);
  const maxRent = parseOptionalInt(draft.max_rent);
  const maxRentPerBed = parseOptionalInt(draft.max_rent_per_bed);

  if (draft.housing_types.length === 0) {
    return { payload: null, validationError: 'Select at least one unit type.' };
  }
  if (minRent !== null && (minRent < 0 || minRent > 20000)) {
    return { payload: null, validationError: 'Min rent must be between $0 and $20,000.' };
  }
  if (maxRent !== null && (maxRent < 200 || maxRent > 25000)) {
    return { payload: null, validationError: 'Max rent must be between $200 and $25,000.' };
  }
  if (maxRentPerBed !== null && (maxRentPerBed < 200 || maxRentPerBed > 8000)) {
    return { payload: null, validationError: 'Max per-bed rent must be between $200 and $8,000.' };
  }
  const effectiveMax = draft.pricing_mode === 'per_bed' ? maxRentPerBed : maxRent;
  if (minRent !== null && effectiveMax !== null && minRent > effectiveMax) {
    return { payload: null, validationError: 'Min rent cannot exceed max rent.' };
  }

  return {
    validationError: null,
    payload: {
      active: draft.active,
      campus_anchor: draft.campus_anchor,
      max_distance_miles: draft.max_distance_miles,
      excluded_micro_zones: draft.excluded_micro_zones,
      pricing_mode: draft.pricing_mode,
      min_rent: minRent,
      max_rent: maxRent,
      max_rent_per_bed: maxRentPerBed,
      housing_types: draft.housing_types,
      move_in_earliest: draft.move_in_earliest,
      move_in_latest: draft.move_in_latest,
      move_in_buffer_days: draft.move_in_buffer_days,
      req_laundry: draft.req_laundry,
      req_cats_ok: draft.req_cats_ok,
      req_dogs_ok: draft.req_dogs_ok,
      req_furnished: draft.req_furnished,
      include_mfte: draft.include_mfte,
      include_call_for_price: draft.include_call_for_price,
      strict_mode: draft.strict_mode,
      muted_building_ids: draft.muted_building_ids,
      excluded_keywords: draft.excluded_keywords,
    },
  };
}

export function CriteriaTab({
  initialCriteria,
  mutedBuildings,
  userStatus,
  testControlsEnabled = false,
  onSaved,
  onMutedBuildingsChange,
  onUserUpdated,
  onAccountDeleted,
}: CriteriaTabProps) {
  const maxRentId = useId();
  const minRentId = useId();
  const anchorId = useId();
  const zonesPanelId = useId();

  const [draft, setDraft] = useState<DraftCriteria>(() => toDraft(initialCriteria));
  const [dirty, setDirty] = useState(false);
  const [zonesOpen, setZonesOpen] = useState(
    () => initialCriteria.excluded_micro_zones.length > 0,
  );
  const [preview, setPreview] = useState<PreviewCount | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unmutingId, setUnmutingId] = useState<string | null>(null);
  const [accountConfirm, setAccountConfirm] = useState<'cancel' | 'delete' | null>(null);
  const [accountBusy, setAccountBusy] = useState<'cancel' | 'resubscribe' | 'delete' | null>(
    null,
  );
  const [accountError, setAccountError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const quarterPresets = useMemo(() => getUwQuarterPresets(), []);
  const abortRef = useRef<AbortController | null>(null);
  const lastCriteriaVersionRef = useRef(
    `${initialCriteria.id}:${initialCriteria.updated_at}`,
  );

  // Sync full draft only when server criteria version changes (preserves unsaved edits on unmute)
  useEffect(() => {
    const version = `${initialCriteria.id}:${initialCriteria.updated_at}`;
    if (version !== lastCriteriaVersionRef.current) {
      lastCriteriaVersionRef.current = version;
      setDraft(toDraft(initialCriteria));
      setDirty(false);
    } else {
      setDraft((prev) => ({
        ...prev,
        muted_building_ids: [...initialCriteria.muted_building_ids],
      }));
    }
  }, [initialCriteria]);

  const { payload, validationError } = useMemo(() => buildPayload(draft), [draft]);

  // Debounced live preview-count
  useEffect(() => {
    if (!payload) {
      return;
    }

    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setPreviewLoading(true);

      try {
        const res = await api.previewCriteriaCount(payload, controller.signal);
        setPreview(res.preview);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        // Keep last preview count on transient errors
      } finally {
        if (abortRef.current === controller) {
          setPreviewLoading(false);
        }
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
    };
  }, [payload]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const updateDraft = (updater: (prev: DraftCriteria) => DraftCriteria) => {
    setDraft(updater);
    setDirty(true);
    setSaveNotice(null);
    setError(null);
  };

  const handlePricingModeChange = (mode: PricingMode) => {
    updateDraft((prev) => {
      if (prev.pricing_mode === mode) return prev;
      const allowed = new Set(
        (mode === 'whole_unit' ? WHOLE_UNIT_TYPES : PER_BED_TYPES).map((t) => t.id),
      );
      const filtered = prev.housing_types.filter((t) => allowed.has(t));
      let nextTypes = filtered;
      if (mode === 'per_bed' && !nextTypes.includes('private_room_shared')) {
        nextTypes =
          nextTypes.length > 0
            ? ['private_room_shared', ...nextTypes]
            : ['private_room_shared', 'studio', '1br', '2br'];
      } else if (nextTypes.length === 0) {
        nextTypes = ['micro_studio', 'studio', '1br', '2br'];
      }
      return {
        ...prev,
        pricing_mode: mode,
        housing_types: nextTypes,
      };
    });
  };

  const toggleHousingType = (typeId: HousingType) => {
    updateDraft((prev) => {
      const exists = prev.housing_types.includes(typeId);
      if (exists && prev.housing_types.length === 1) {
        // Keep at least one unit type selected
        return prev;
      }
      const next = exists
        ? prev.housing_types.filter((t) => t !== typeId)
        : [...prev.housing_types, typeId];
      return { ...prev, housing_types: next };
    });
  };

  const toggleMicroZone = (zone: MicroZone) => {
    updateDraft((prev) => {
      const exists = prev.excluded_micro_zones.includes(zone);
      return {
        ...prev,
        excluded_micro_zones: exists
          ? prev.excluded_micro_zones.filter((z) => z !== zone)
          : [...prev.excluded_micro_zones, zone],
      };
    });
  };

  const activePresetId = useMemo(() => {
    if (!draft.move_in_earliest && !draft.move_in_latest) return 'any';
    const matched = quarterPresets.find(
      (p) => p.earliest === draft.move_in_earliest && p.latest === draft.move_in_latest,
    );
    return matched ? matched.id : 'custom';
  }, [draft.move_in_earliest, draft.move_in_latest, quarterPresets]);

  const handleSelectPreset = (presetId: string) => {
    if (presetId === 'any') {
      updateDraft((prev) => ({
        ...prev,
        move_in_earliest: null,
        move_in_latest: null,
      }));
      return;
    }
    const found = quarterPresets.find((p) => p.id === presetId);
    if (!found) return;
    updateDraft((prev) => ({
      ...prev,
      move_in_earliest: found.earliest,
      move_in_latest: found.latest,
    }));
  };

  const handleUnmuteBuilding = async (buildingId: string) => {
    setUnmutingId(buildingId);
    setError(null);
    try {
      const res = await api.unmuteBuilding(buildingId);
      setDraft((prev) => ({
        ...prev,
        muted_building_ids: res.mutedBuildingIds,
      }));
      if (!dirty) {
        setPreview(res.preview);
      }
      onMutedBuildingsChange(res.mutedBuildingIds, res.mutedBuildings);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to unmute building.');
    } finally {
      setUnmutingId(null);
    }
  };

  const handleCancelSubscription = async () => {
    setAccountBusy('cancel');
    setAccountError(null);
    try {
      const res = await api.unsubscribeAccount();
      setAccountConfirm(null);
      onUserUpdated(res.user);
    } catch (err) {
      setAccountError(
        err instanceof ApiError ? err.message : 'Unable to cancel subscription.',
      );
    } finally {
      setAccountBusy(null);
    }
  };

  const handleResubscribe = async () => {
    setAccountBusy('resubscribe');
    setAccountError(null);
    try {
      const res = await api.resubscribeAccount();
      setAccountConfirm(null);
      onUserUpdated(res.user);
    } catch (err) {
      setAccountError(err instanceof ApiError ? err.message : 'Unable to resubscribe.');
    } finally {
      setAccountBusy(null);
    }
  };

  const handleDeleteAccount = async () => {
    setAccountBusy('delete');
    setAccountError(null);
    try {
      await api.deleteAccount();
      onAccountDeleted();
    } catch (err) {
      setAccountError(err instanceof ApiError ? err.message : 'Unable to delete account.');
      setAccountBusy(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!payload) {
      setError(validationError ?? 'Check criteria inputs.');
      return;
    }

    setSaving(true);
    setError(null);
    setSaveNotice(null);

    try {
      const res = await api.saveCriteria(payload);
      setPreview(res.preview);
      setDirty(false);
      setSaveNotice('Saved');
      onSaved(res.criteria, res.preview, res.mutedBuildings ?? mutedBuildings);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save criteria.');
    } finally {
      setSaving(false);
    }
  };

  const unitTypes = draft.pricing_mode === 'whole_unit' ? WHOLE_UNIT_TYPES : PER_BED_TYPES;
  const distanceChoices = DISTANCE_OPTIONS.includes(draft.max_distance_miles)
    ? DISTANCE_OPTIONS
    : [...DISTANCE_OPTIONS, draft.max_distance_miles].sort((a, b) => a - b);

  const previewSummary = useMemo(() => {
    if (!preview) return previewLoading ? 'Checking matches…' : '—';
    const base = `${preview.totalMatches} ${preview.totalMatches === 1 ? 'match' : 'matches'}`;
    if (preview.totalMatches === 0 || !testControlsEnabled) return base;
    if (preview.alreadySentCount > 0) {
      return `${base} · ${preview.alreadySentCount} sent, ${preview.remainingUnsentCount} staged`;
    }
    return `${base} · ${preview.initialBatchCount} initial, ${preview.heldBackAfterInitial} staged`;
  }, [preview, previewLoading, testControlsEnabled]);

  return (
    <form onSubmit={handleSubmit} method="post" noValidate className="pb-24">
      <div className="max-w-2xl mx-auto space-y-6">
        <p className="text-sm text-[#71717a]">
          Any newly found housing matching the criteria below will be emailed to you automatically each day.
        </p>

        {/* Pricing mode */}
        <fieldset className="bg-white border border-[#e4e4e7] rounded-lg p-4 sm:p-5 space-y-5">
          <legend className="visually-hidden">Rent and unit types</legend>

          <div>
            <span className="block text-xs font-medium text-[#71717a] mb-2">
              Lease type
            </span>
            <div className="grid grid-cols-2 p-1 bg-[#f4f4f5] rounded-md border border-[#e4e4e7]">
              {(
                [
                  { id: 'whole_unit', label: 'Whole Unit' },
                  { id: 'per_bed', label: 'Per-Bed' },
                ] as const
              ).map((opt) => {
                const selected = draft.pricing_mode === opt.id;
                return (
                  <label
                    key={opt.id}
                    className={`flex items-center justify-center min-h-[38px] text-sm font-medium rounded cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                      selected
                        ? 'bg-[#18181b] text-white'
                        : 'text-[#71717a] hover:text-[#18181b]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="pricing_mode"
                      value={opt.id}
                      checked={selected}
                      onChange={() => handlePricingModeChange(opt.id)}
                      className="visually-hidden"
                    />
                    {opt.label}
                  </label>
                );
              })}
            </div>
          </div>

          {/* Rent inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label
                htmlFor={maxRentId}
                className="block text-xs font-medium text-[#71717a]"
              >
                {draft.pricing_mode === 'whole_unit'
                  ? 'Max monthly rent ($)'
                  : 'Max rent per bed ($)'}
              </label>
              <input
                id={maxRentId}
                name={draft.pricing_mode === 'whole_unit' ? 'max_rent' : 'max_rent_per_bed'}
                type="number"
                inputMode="numeric"
                min={200}
                max={draft.pricing_mode === 'whole_unit' ? 25000 : 8000}
                step={50}
                value={
                  draft.pricing_mode === 'whole_unit'
                    ? draft.max_rent
                    : draft.max_rent_per_bed
                }
                onChange={(e) => {
                  const val = e.target.value;
                  updateDraft((prev) =>
                    prev.pricing_mode === 'whole_unit'
                      ? { ...prev, max_rent: val }
                      : { ...prev, max_rent_per_bed: val },
                  );
                }}
                placeholder={draft.pricing_mode === 'whole_unit' ? '2800' : '1500'}
                className="w-full min-h-[42px] px-3 py-2 text-base sm:text-sm bg-white text-[#18181b] placeholder:text-[#a1a1aa] border border-[#d4d4d8] rounded-md"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={minRentId}
                className="block text-xs font-medium text-[#71717a]"
              >
                Min rent (optional)
              </label>
              <input
                id={minRentId}
                name="min_rent"
                type="number"
                inputMode="numeric"
                min={0}
                max={20000}
                step={50}
                value={draft.min_rent}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, min_rent: e.target.value }))
                }
                placeholder="Any"
                className="w-full min-h-[42px] px-3 py-2 text-base sm:text-sm bg-white text-[#18181b] placeholder:text-[#a1a1aa] border border-[#d4d4d8] rounded-md"
              />
            </div>
          </div>

          {/* Unit types */}
          <div>
            <span className="block text-xs font-medium text-[#71717a] mb-2">
              Unit types
            </span>
            <div className="flex flex-wrap gap-2">
              {unitTypes.map((type) => {
                const checked = draft.housing_types.includes(type.id);
                return (
                  <label
                    key={type.id}
                    className={`inline-flex items-center min-h-[38px] px-3 py-1.5 text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                      checked
                        ? 'bg-[#18181b] text-white border-[#18181b]'
                        : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      name="housing_types"
                      value={type.id}
                      checked={checked}
                      onChange={() => toggleHousingType(type.id)}
                      className="visually-hidden"
                    />
                    {type.label}
                  </label>
                );
              })}
            </div>
          </div>
        </fieldset>

        {/* Move-in & Location */}
        <fieldset className="bg-white border border-[#e4e4e7] rounded-lg p-4 sm:p-5 space-y-5">
          <legend className="visually-hidden">Move-in window and campus distance</legend>

          {/* UW Quarter presets */}
          <div>
            <div className="flex items-baseline justify-between gap-2 mb-2">
              <span className="text-xs font-medium text-[#71717a]">Move-in</span>
              {draft.move_in_earliest && draft.move_in_latest && (
                <span className="text-xs text-[#71717a] tabular-nums">
                  {draft.move_in_earliest} – {draft.move_in_latest}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                { id: 'any', label: 'Any' },
                ...quarterPresets.map((p) => ({
                  id: p.id,
                  label: PRESET_SHORT_LABELS[p.id] ?? p.label,
                })),
              ].map((opt) => {
                const selected = activePresetId === opt.id;
                return (
                  <label
                    key={opt.id}
                    className={`inline-flex items-center min-h-[38px] px-3 py-1.5 text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                      selected
                        ? 'bg-[#18181b] text-white border-[#18181b]'
                        : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="move_in_preset"
                      value={opt.id}
                      checked={selected}
                      onChange={() => handleSelectPreset(opt.id)}
                      className="visually-hidden"
                    />
                    {opt.label}
                  </label>
                );
              })}
            </div>
          </div>

          {/* Max Distance + Campus Anchor */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <span className="block text-xs font-medium text-[#71717a] mb-2">
                Max distance
              </span>
              <div className="flex flex-wrap gap-1.5">
                {distanceChoices.map((mi) => {
                  const selected = draft.max_distance_miles === mi;
                  return (
                    <label
                      key={mi}
                      className={`inline-flex items-center justify-center min-h-[40px] px-3 text-sm rounded-md border cursor-pointer transition-colors tabular-nums has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                        selected
                          ? 'bg-[#18181b] text-white border-[#18181b]'
                          : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="max_distance_miles"
                        value={mi}
                        checked={selected}
                        onChange={() =>
                          updateDraft((prev) => ({ ...prev, max_distance_miles: mi }))
                        }
                        className="visually-hidden"
                      />
                      {mi} mi
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={anchorId}
                className="block text-xs font-medium text-[#71717a]"
              >
                Campus anchor
              </label>
              <select
                id={anchorId}
                name="campus_anchor"
                value={draft.campus_anchor}
                onChange={(e) =>
                  updateDraft((prev) => ({
                    ...prev,
                    campus_anchor: e.target.value as CampusAnchorId,
                  }))
                }
                className="w-full min-h-[42px] px-3 py-2 text-base sm:text-sm bg-white text-[#18181b] border border-[#d4d4d8] rounded-md"
              >
                {ANCHOR_ORDER.map((a) => (
                  <option key={a.id} value={a.id} title={UW_CAMPUS_ANCHORS[a.id].description}>
                    {a.shortLabel}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Collapsible Micro-zone exclusions */}
          <div className="pt-2 border-t border-[#e4e4e7]">
            <button
              type="button"
              aria-expanded={zonesOpen}
              aria-controls={zonesPanelId}
              onClick={() => setZonesOpen((o) => !o)}
              className="flex items-center justify-between w-full min-h-[36px] text-sm text-[#18181b] hover:text-[#71717a] transition-colors cursor-pointer"
            >
              <span className="font-medium">
                Exclude micro-zones
                {draft.excluded_micro_zones.length > 0 && (
                  <span className="ml-1.5 text-xs font-normal text-[#71717a]">
                    ({draft.excluded_micro_zones.length})
                  </span>
                )}
              </span>
              <span className="text-xs text-[#71717a]">{zonesOpen ? 'Hide' : 'Show'}</span>
            </button>

            {zonesOpen && (
              <div
                id={zonesPanelId}
                className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2"
              >
                {MICRO_ZONE_SHORT_LABELS.map((z) => {
                  const excluded = draft.excluded_micro_zones.includes(z.id);
                  const info = UW_MICRO_ZONES[z.id];
                  return (
                    <label
                      key={z.id}
                      title={info.label}
                      className="flex items-center gap-2.5 min-h-[34px] px-2.5 py-1.5 rounded border border-[#e4e4e7] bg-[#fafafa] text-sm text-[#18181b] cursor-pointer hover:border-[#d4d4d8]"
                    >
                      <input
                        type="checkbox"
                        name="excluded_micro_zones"
                        value={z.id}
                        checked={excluded}
                        onChange={() => toggleMicroZone(z.id)}
                        className="h-4 w-4 accent-[#18181b]"
                      />
                      <span className="truncate">{z.label}</span>
                      {z.barrier && (
                        <span className="ml-auto text-xs text-[#71717a] shrink-0">
                          {z.barrier}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </fieldset>

        {/* Amenities & Filters */}
        <fieldset className="bg-white border border-[#e4e4e7] rounded-lg p-4 sm:p-5 space-y-5">
          <legend className="visually-hidden">Amenities and filters</legend>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <span className="block text-xs font-medium text-[#71717a] mb-2">
                Laundry
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'any', label: 'Any' },
                    { id: 'in_building', label: 'In-building' },
                    { id: 'in_unit', label: 'In-unit' },
                  ] as const
                ).map((opt) => {
                  const selected = draft.req_laundry === opt.id;
                  return (
                    <label
                      key={opt.id}
                      className={`inline-flex items-center min-h-[38px] px-3 text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                        selected
                          ? 'bg-[#18181b] text-white border-[#18181b]'
                          : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="req_laundry"
                        value={opt.id}
                        checked={selected}
                        onChange={() =>
                          updateDraft((prev) => ({ ...prev, req_laundry: opt.id }))
                        }
                        className="visually-hidden"
                      />
                      {opt.label}
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-[#71717a] mb-2">
                Furnished
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'any', label: 'Any' },
                    { id: 'required', label: 'Furnished' },
                    { id: 'unfurnished_only', label: 'Unfurnished' },
                  ] as const
                ).map((opt) => {
                  const selected = draft.req_furnished === opt.id;
                  return (
                    <label
                      key={opt.id}
                      className={`inline-flex items-center min-h-[38px] px-3 text-sm rounded-md border cursor-pointer transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#18181b] ${
                        selected
                          ? 'bg-[#18181b] text-white border-[#18181b]'
                          : 'bg-white text-[#18181b] border-[#d4d4d8] hover:border-[#18181b]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="req_furnished"
                        value={opt.id}
                        checked={selected}
                        onChange={() =>
                          updateDraft((prev) => ({ ...prev, req_furnished: opt.id }))
                        }
                        className="visually-hidden"
                      />
                      {opt.label}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-2.5 pt-2 border-t border-[#e4e4e7]">
            <label className="inline-flex items-center gap-2 min-h-[34px] text-sm text-[#18181b] cursor-pointer">
              <input
                type="checkbox"
                name="req_cats_ok"
                checked={draft.req_cats_ok}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, req_cats_ok: e.target.checked }))
                }
                className="h-4 w-4 accent-[#18181b]"
              />
              Cats OK
            </label>

            <label className="inline-flex items-center gap-2 min-h-[34px] text-sm text-[#18181b] cursor-pointer">
              <input
                type="checkbox"
                name="req_dogs_ok"
                checked={draft.req_dogs_ok}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, req_dogs_ok: e.target.checked }))
                }
                className="h-4 w-4 accent-[#18181b]"
              />
              Dogs OK
            </label>

            <label className="inline-flex items-center gap-2 min-h-[34px] text-sm text-[#18181b] cursor-pointer">
              <input
                type="checkbox"
                name="include_mfte"
                checked={draft.include_mfte}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, include_mfte: e.target.checked }))
                }
                className="h-4 w-4 accent-[#18181b]"
              />
              Include MFTE
            </label>

            <label className="inline-flex items-center gap-2 min-h-[34px] text-sm text-[#18181b] cursor-pointer">
              <input
                type="checkbox"
                name="include_call_for_price"
                checked={draft.include_call_for_price}
                onChange={(e) =>
                  updateDraft((prev) => ({
                    ...prev,
                    include_call_for_price: e.target.checked,
                  }))
                }
                className="h-4 w-4 accent-[#18181b]"
              />
              Call for price
            </label>

            <label className="inline-flex items-center gap-2 min-h-[34px] text-sm text-[#18181b] cursor-pointer">
              <input
                type="checkbox"
                name="strict_mode"
                checked={draft.strict_mode}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, strict_mode: e.target.checked }))
                }
                className="h-4 w-4 accent-[#18181b]"
              />
              Exact matches only
            </label>
          </div>
        </fieldset>

        {/* Muted buildings (only shown when non-empty) */}
        {mutedBuildings.length > 0 && (
          <section className="bg-white border border-[#e4e4e7] rounded-lg overflow-hidden">
            <div className="px-4 sm:px-5 py-3 border-b border-[#e4e4e7] flex items-center justify-between">
              <h2 className="text-xs font-medium text-[#71717a]">
                Muted buildings ({mutedBuildings.length})
              </h2>
            </div>
            <ul className="divide-y divide-[#e4e4e7]">
              {mutedBuildings.map((b) => {
                const primaryLabel = b.name || b.address;
                const showSecondary = Boolean(b.name && b.address && b.name !== b.address);
                const isUnmuting = unmutingId === b.id;
                return (
                  <li
                    key={b.id}
                    className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm text-[#18181b] truncate">{primaryLabel}</p>
                      {showSecondary && (
                        <p className="text-xs text-[#71717a] truncate">{b.address}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={unmutingId !== null}
                      onClick={() => void handleUnmuteBuilding(b.id)}
                      className="min-h-[32px] px-3 py-1 text-xs font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] disabled:opacity-50 rounded-md transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isUnmuting ? 'Unmuting…' : 'Unmute'}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Minimal hairline Subscription & Account footer */}
        <section className="pt-4 border-t border-[#e4e4e7] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <h2 className="font-medium text-[#18181b]">Subscription</h2>
              <span className="text-[#71717a]">
                {userStatus === 'unsubscribed'
                  ? 'Canceled'
                  : userStatus === 'paused'
                    ? 'Paused'
                    : 'Active'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {userStatus === 'unsubscribed' ? (
                <button
                  type="button"
                  disabled={accountBusy !== null}
                  onClick={() => void handleResubscribe()}
                  className="min-h-[34px] px-3 py-1 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  {accountBusy === 'resubscribe' ? 'Resubscribing…' : 'Resubscribe'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={accountBusy !== null}
                  onClick={() =>
                    setAccountConfirm((prev) => (prev === 'cancel' ? null : 'cancel'))
                  }
                  className="min-h-[34px] px-3 py-1 text-xs font-medium text-[#18181b] bg-white hover:bg-[#f4f4f5] border border-[#d4d4d8] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  Cancel subscription
                </button>
              )}

              <button
                type="button"
                disabled={accountBusy !== null}
                onClick={() =>
                  setAccountConfirm((prev) => (prev === 'delete' ? null : 'delete'))
                }
                className="min-h-[34px] px-2.5 py-1 text-xs text-[#71717a] hover:text-[#18181b] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                Delete account
              </button>
            </div>
          </div>

          <p className="text-xs text-[#71717a]">
            Canceling your subscription stops all email notifications immediately. Your saved criteria are kept, and you can resubscribe at any time.
          </p>

          {accountConfirm === 'cancel' && (
            <div className="p-3 bg-white border border-[#d4d4d8] rounded-md flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-[#18181b]">Stop email alerts?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={accountBusy !== null}
                  onClick={() => setAccountConfirm(null)}
                  className="min-h-[32px] px-2.5 text-xs text-[#71717a] hover:text-[#18181b] cursor-pointer"
                >
                  Keep
                </button>
                <button
                  type="button"
                  disabled={accountBusy !== null}
                  onClick={() => void handleCancelSubscription()}
                  className="min-h-[32px] px-3 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded cursor-pointer"
                >
                  {accountBusy === 'cancel' ? 'Canceling…' : 'Confirm cancel'}
                </button>
              </div>
            </div>
          )}

          {accountConfirm === 'delete' && (
            <div className="p-3 bg-white border border-[#d4d4d8] rounded-md flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-[#18181b]">
                Permanently delete account and saved criteria?
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={accountBusy !== null}
                  onClick={() => setAccountConfirm(null)}
                  className="min-h-[32px] px-2.5 text-xs text-[#71717a] hover:text-[#18181b] cursor-pointer"
                >
                  Keep
                </button>
                <button
                  type="button"
                  disabled={accountBusy !== null}
                  onClick={() => void handleDeleteAccount()}
                  className="min-h-[32px] px-3 text-xs font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded cursor-pointer"
                >
                  {accountBusy === 'delete' ? 'Deleting…' : 'Confirm delete'}
                </button>
              </div>
            </div>
          )}

          {accountError && (
            <p role="alert" className="text-xs text-[#b91c1c]">
              {accountError}
            </p>
          )}
        </section>
      </div>

      {/* Sticky bottom live preview & Save bar */}
      <div className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-sm border-t border-[#e4e4e7] z-20">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <div className="min-w-0" aria-live="polite">
            {error || validationError ? (
              <p role="alert" className="text-sm text-[#b91c1c] truncate">
                {error ?? validationError}
              </p>
            ) : (
              <>
                <p className="text-sm font-medium text-[#18181b] tabular-nums truncate">
                  {previewSummary}
                </p>
                {preview?.totalMatches === 0 && preview.zeroMatchHint && (
                  <p className="text-xs text-[#71717a] truncate">
                    {preview.zeroMatchHint}
                  </p>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {saveNotice && !dirty && (
              <span className="text-xs text-[#71717a]" role="status">
                {saveNotice}
              </span>
            )}
            <button
              type="submit"
              disabled={saving}
              className="min-h-[40px] px-5 py-2 text-sm font-medium text-white bg-[#18181b] hover:bg-[#27272a] disabled:opacity-50 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
