import { z } from "zod";
import { TagSlugSchema, CampaignEntityTypeSchema, type CampaignEntityType } from "./tag-schemas";
import { ScopeSchema } from "./schemas";
import { CAMPAIGN_ENTITY_TYPES } from "./tag-schemas";

/**
 * Strict search input schema and DTO types (upgrade plan section 4 tool 42).
 * CampaignMemory is part of global Admin/MCP search; the entity-type cap is
 * derived from the authoritative selector tuple length.
 */

const ENTITY_TYPE_CAP = CAMPAIGN_ENTITY_TYPES.length;

export const SearchQuerySchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1, "Search query must not be empty.")
      .max(200, "Search query must not exceed 200 characters."),
    entityTypes: z
      .array(CampaignEntityTypeSchema)
      .min(1)
      .max(ENTITY_TYPE_CAP)
      .optional()
      .transform((val) => (val ? ([...new Set(val)] as CampaignEntityType[]) : undefined)),
    tags: z
      .array(TagSlugSchema)
      .min(1)
      .max(10)
      .optional()
      .transform((val) => (val ? ([...new Set(val)] as string[]) : undefined)),
    scope: ScopeSchema,
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).max(10000).default(0),
  })
  .strict();

export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export interface SearchResultDto {
  entityType: CampaignEntityType;
  id: string;
  title: string;
  snippet: string;
  status: string | null;
  tags: string[];
  updatedAt: string;
  href: string;
  /** Nullable ISO archive timestamp; null means current. */
  archivedAt: string | null;
  /** Optimistic-concurrency version for actionable rows, or null. */
  version: number | null;
  /** Human label for non-current rows (ARCHIVED / SUPERSEDED / EXPIRED). */
  lifecycleLabel: string | null;
}

export interface SearchOutputDto {
  items: SearchResultDto[];
  total: number;
  limit: number;
  offset: number;
}
