import { neon } from '@neondatabase/serverless';

export interface PagesEnv {
  DATABASE_URL: string;
}

export function getDb(env: PagesEnv) {
  if (!env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not configured in Cloudflare Pages environment variables.');
  }

  return neon(env.DATABASE_URL);
}

export const listingColumns = `
  id,
  version,
  archived_at AS "archivedAt",
  archived_by_name AS "archivedByName",
  assigned_agent_user_id AS "assignedAgentUserId",
  (SELECT coalesce(nullif(u.display_name,''),u.username) FROM auth_users u WHERE u.id=assigned_agent_user_id) AS "assignedAgentName",
  property,
  project_category AS "projectCategory",
  location,
  tenure,
  pm,
  created_by_user_id AS "createdByUserId",
  created_by_name AS "createdByName",
  is_priority AS "isPriority",
  ignored_data_warnings AS "ignoredDataWarnings",
  negotiator,
  agent,
  no_tel AS "noTel",
  available_units AS "availableUnits",
  asking_price AS "askingPrice",
  status,
  date,
  property_guru_repost_date::text AS "propertyGuruRepostDate",
  property_guru_repost_mode AS "propertyGuruRepostMode",
  renew_status AS "renewStatus",
  notes,
  updated_by_user_id AS "updatedByUserId",
  updated_by_name AS "updatedByName",
  updated_by_email AS "updatedByEmail",
  last_updated_at AS "lastUpdatedAt",
  created_at AS "createdAt"
`;

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unexpected database error';
}
