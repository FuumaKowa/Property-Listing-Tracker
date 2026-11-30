import { OwnerListing } from '../ownerListing';

export interface OwnerListingDb {
  query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
}

// Legacy baseline for database bootstrap and isolated fixtures.
// Apply the checked-in migrations before starting the API.
export const ownerListingsTableSql = `CREATE TABLE IF NOT EXISTS owner_listings (
  id SERIAL PRIMARY KEY,
  owner_name TEXT NOT NULL CHECK (length(trim(owner_name)) BETWEEN 1 AND 200),
  no_tel TEXT NOT NULL CHECK (length(trim(no_tel)) BETWEEN 1 AND 50),
  property_name TEXT NOT NULL CHECK (length(trim(property_name)) BETWEEN 1 AND 300),
  property_link TEXT NOT NULL DEFAULT '',
  property_type TEXT NOT NULL CHECK (property_type IN ('landed', 'highrise', 'land', 'commercial')),
  property_price NUMERIC(18,2) NOT NULL CHECK (property_price >= 0),
  status TEXT NOT NULL DEFAULT 'Unlisted' CHECK (status IN ('Listed', 'Unlisted')),
  updated_by_name TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
)`;

// Upgrade owner tables created before property links were introduced.
export const ownerListingsLinkSql = "ALTER TABLE owner_listings ADD COLUMN IF NOT EXISTS property_link TEXT NOT NULL DEFAULT ''";

export const ownerColumns = `id, owner_name AS "ownerName", no_tel AS "noTel", property_name AS "propertyName",
  property_link AS "propertyLink", property_type AS "propertyType", coalesce(property_price::text,'') AS "propertyPrice", status,
  CASE WHEN transaction_type IN ('rent','sale') THEN transaction_type ELSE NULL END AS "transactionType", location, version, created_at AT TIME ZONE 'UTC' AS "createdAt", assigned_agent_id AS "assignedAgentId", assigned_agent_name AS "assignedAgentName",
  assigned_agent_id AS "assignedAgentUserId", assigned_at AS "assignedAt", last_agent_activity_at AS "lastAgentActivityAt", seeding_status AS "seedingStatus",
  coalesce(last_agent_activity_at,assigned_at)+interval '3 days' AS "activityDueAt",
  (status='Unlisted' AND assigned_agent_id IS NOT NULL AND coalesce(last_agent_activity_at,assigned_at)+interval '3 days'<=now()) AS "needsAttention"`;
const columns=ownerColumns;

export async function readOwnerListings(db: OwnerListingDb): Promise<OwnerListing[]> {
  return await db.query(`SELECT ${columns} FROM owner_listings ORDER BY id`) as unknown as OwnerListing[];
}

// Keep large collection decoding and JSON serialization out of the Pages Worker.
// Return text (not a PostgreSQL JSON type), so the driver transports one string.
// Explicit UTC dates retain the existing Date.toJSON() wire contract, including nulls.
const dateJson = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const wireDates = (alias: string) => `jsonb_build_object(
  'createdAt',${dateJson(alias+'."createdAt"')},'assignedAt',${dateJson(alias+'."assignedAt"')},
  'lastAgentActivityAt',${dateJson(alias+'."lastAgentActivityAt"')},'activityDueAt',${dateJson(alias+'."activityDueAt"')})`;
export async function readOwnerListingsResponse(db: OwnerListingDb, agentId?: number, ownerId?: number): Promise<string> {
  const params:unknown[]=[],where:string[]=[];
  if(agentId!==undefined){params.push(agentId);where.push('assigned_agent_id=$'+params.length);}
  if(ownerId!==undefined){params.push(ownerId);where.push('id=$'+params.length);}
  const rows = await db.query(`SELECT json_build_object('success',true,'data',
    coalesce(json_agg(to_jsonb(r) || ${wireDates('r')} ORDER BY r.id),'[]'::json))::text AS payload
    FROM (SELECT ${columns} FROM owner_listings ${where.length?'WHERE '+where.join(' AND '):''}) r`,params);
  const payload=rows[0]?.payload;
  if (typeof payload!=='string') throw new Error('Owner listing response is unavailable.');
  return payload;
}

// Complete fresh contact history without transferring property descriptions,
// links, assignments and prices for every normal row on every safety check.
// Invalid phone rows retain full identity for fail-closed client validation.
export async function readOwnerContactHistoryResponse(db:OwnerListingDb,agentId?:number):Promise<string>{
  // Match the browser's ECMAScript whitespace rules, including pasted NBSP
  // and narrow spaces; PostgreSQL POSIX whitespace varies by server locale.
  const whitespace='\t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  const rows=await db.query(`WITH scoped AS (
    SELECT ${columns},btrim(translate(no_tel,'${whitespace}',repeat(' ',${whitespace.length}))) AS trimmed,
      regexp_replace(no_tel,'[^0-9]','','g') AS digits
    FROM owner_listings ${agentId===undefined?'':'WHERE assigned_agent_id=$1'}
  ),normalized AS (
    SELECT *,CASE WHEN left(digits,1)='0' THEN '60'||substr(digits,2) ELSE digits END AS _phone FROM scoped
  ),r AS (
    SELECT *,coalesce(trimmed ~ '^[+]?[0-9 ().-]+$' AND _phone ~ '^601[0-9]{8,9}$',false) AS _valid FROM normalized
  ) SELECT json_build_object('success',true,'data',json_build_object('complete',true,
    'blocked_phones',coalesce((SELECT json_agg(n ORDER BY n) FROM (
      SELECT DISTINCT _phone AS n FROM r WHERE _valid AND "seedingStatus" IS NOT NULL AND "seedingStatus" NOT IN ('Invalid link','Not started')
    ) blocked),'[]'::json),
    'invalid_rows',coalesce((SELECT json_agg((to_jsonb(r)-'trimmed'-'digits'-'_phone'-'_valid') || ${wireDates('r')} ORDER BY id) FROM r WHERE NOT _valid),'[]'::json)
  ))::text AS payload`,agentId===undefined?[]:[agentId]);
  const payload=rows[0]?.payload;
  if(typeof payload!=='string')throw new Error('Owner contact history is unavailable.');
  return payload;
}
