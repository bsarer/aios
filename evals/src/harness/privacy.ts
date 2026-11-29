/**
 * Privacy level of a model as Astra would call it (plan §2.3):
 *   L  on this computer (Ollama on loopback)
 *   Z  OpenRouter has a zero-data-retention endpoint for it (GET /api/v1/endpoints/zdr, checked
 *      against openrouter.ai/docs/guides/features/zdr on 2026-11-29: `data[].model_id`, with
 *      `safety_retention` false)
 *   D  cloud, with Astra's `provider.data_collection = "deny"` routing only
 *   ?  cloud without either (another provider, or routing that doesn't deny data collection)
 */
import { z } from 'zod';
import type { ModelRoleConfig } from '@aios/shared';

export type Privacy = 'L' | 'Z' | 'D' | '?';

const ZdrList = z.looseObject({ data: z.array(z.looseObject({ model_id: z.string(), safety_retention: z.boolean().optional() })) });

/** Model ids with a zero-data-retention endpoint on OpenRouter, or null when the list can't be read. */
export async function zdrModels(base: Pick<ModelRoleConfig, 'baseUrl'>, fetcher: typeof fetch = fetch): Promise<Set<string> | null> {
  if (new URL(base.baseUrl).hostname !== 'openrouter.ai') return null;
  try {
    const res = await fetcher(`${base.baseUrl.replace(/\/$/, '')}/endpoints/zdr`);
    if (!res.ok) return null;
    const list = ZdrList.parse(await res.json());
    return new Set(list.data.filter((e) => e.safety_retention !== true).map((e) => e.model_id));
  } catch {
    return null;
  }
}

export function privacyOf(model: string, local: boolean, base: Pick<ModelRoleConfig, 'extraBody'>, zdr: Set<string> | null): Privacy {
  if (local) return 'L';
  if (zdr?.has(model)) return 'Z';
  const provider = base.extraBody.provider as { data_collection?: unknown; zdr?: unknown } | undefined;
  if (provider?.zdr === true) return 'Z';
  return provider?.data_collection === 'deny' ? 'D' : '?';
}
