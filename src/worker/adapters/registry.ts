import type { AdapterType } from '../../shared/types';
import { appFolioAdapter } from './appfolio';
import { entrataAdapter } from './entrata';
import { jonahAdapter } from './jonah';
import { tripalinkAdapter } from './tripalink';
import type { HousingSourceAdapter } from './types';
import { uwRentsAdapter } from './uwrents';

const ADAPTERS: Record<AdapterType, HousingSourceAdapter> = {
  uwrents_wp: uwRentsAdapter,
  appfolio_ssr: appFolioAdapter,
  entrata_wp: entrataAdapter,
  jonah_jsonld: jonahAdapter,
  tripalink_next: tripalinkAdapter,
};

export function getSourceAdapter(adapterType: AdapterType): HousingSourceAdapter {
  const adapter = ADAPTERS[adapterType];
  if (!adapter) {
    throw new Error(`Unsupported adapter type: ${adapterType}`);
  }
  return adapter;
}
