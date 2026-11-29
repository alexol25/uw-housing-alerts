import type { AdapterType } from '../../shared/types';
import type { ScrapedListing } from '../../shared/schemas';

export interface AdapterSourceConfig {
  sourceId: string;
  adapterType: AdapterType;
  baseUrl: string;
  config: Record<string, unknown>;
  cursor: Record<string, unknown> | null;
}

export interface AdapterContext {
  fetchImpl?: typeof fetch;
  now?: Date;
  politeDelayMs?: number;
}

export interface AdapterResult {
  sourceId: string;
  httpStatus: number;
  durationMs: number;
  rawCount: number;
  listings: ScrapedListing[];
  warnings: string[];
  nextCursor: Record<string, unknown> | null;
  /** True when the adapter performed a partial/cursor sweep (do not stale-expire unseen items). */
  partialSweep?: boolean;
}

export interface HousingSourceAdapter {
  readonly adapterType: AdapterType;
  fetchAndParse(cfg: AdapterSourceConfig, ctx?: AdapterContext): Promise<AdapterResult>;
}
