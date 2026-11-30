import { AuthEnv, authError, getSessionUser } from "./_auth";
import { getDb, json } from "./_db";
import {
  type OwnerListingDb,
  ownerColumns,
  readOwnerListingsResponse,
  readOwnerContactHistoryResponse,
} from "../../src/db/ownerListings";
import { validateOwnerListing, OWNER_STATUSES, OWNER_SEEDING_STAGES } from "../../src/ownerListing";
import { importOwners } from "./_owner-import";
import { ownerPromotionCtes, ownerAssignmentSyncCtes } from './_owner-promotion';
import { importOwnerSummaryReport } from './_owner-summary-report';
import { importListingReport } from './_listing-report';

interface Context {
  env: AuthEnv;
  request: Request;
  params?: { id?: string };
  action?: string;
}
export interface OwnerServices {
  authenticate: typeof getSessionUser;
  connect: (env: AuthEnv) => OwnerListingDb;
  transact?: (
    env: AuthEnv,
    statements: { sql: string; params: any[] }[],
  ) => Promise<Record<string, any>[][]>;
}
const defaults: OwnerServices = {
  authenticate: getSessionUser,
  connect: getDb,
  transact: async (env, statements) => {
    const db = getDb(env);
    return db.transaction(
      statements.map((s) => db.query(s.sql, s.params)),
      { isolationLevel: "ReadCommitted" },
    );
  },
};
const fail = (error: string, status = 400) => json({ error }, status);
export async function handleOwnerListings(
  { env, request, params, action }: Context,
  services: OwnerServices = defaults,
) {
  try {
    const user = await services.authenticate(request, env);
    if (!user) return authError();
    if (user.role==='agent' && ['listing-report','summary-report','import'].includes(action||'')) return fail('This action is available to Admins and existing tracker users.',403);
    if (action === 'listing-report') return await importListingReport(request,env,services,user);
    if (action === 'summary-report') return await importOwnerSummaryReport(request,env,services,user);
    if (action === "import")
      return await importOwners(request, env, services, user);
    const db = services.connect(env),
      method = request.method,
      admin = ["admin", "super_admin"].includes(user.role),
      agent = user.role === 'agent',
      name = user.displayName || user.username;
    const id = params?.id === undefined ? undefined : Number(params.id);
    if (
      id !== undefined &&
      (!/^[1-9]\d*$/.test(params!.id!) || !Number.isSafeInteger(id))
    )
      return fail("Invalid owner listing ID.");
    if (action === "settings") {
      if (method === "GET") {
        const rules = await db.query(
          'SELECT key,agent_label AS "agentLabel",areas,user_id AS "userId" FROM owner_assignment_rules ORDER BY key',
        );
        const agents = await db.query(
          `SELECT id,coalesce(nullif(display_name,''),username) AS name FROM auth_users ${agent?'WHERE id='+user.id:''} ORDER BY username`,
        );
        return json({ success: true, data: { rules:agent?rules.filter((r:any)=>r.userId===user.id):rules, agents } });
      }
      if (method !== "PATCH") return fail("Method not allowed.", 405);
      if (agent) return fail('Assignment settings are for Admins.',403);
      if (!admin) return fail("Only Admin can configure assignments.", 403);
      const body = await request.json();
      if (!body || typeof body !== "object" || Array.isArray(body))
        return fail("Invalid request.");
      if (
        typeof body.key !== "string" ||
        !(
          body.userId === null ||
          (Number.isSafeInteger(body.userId) && body.userId > 0)
        )
      )
        return fail("Select an agent account.");
      const isManagedAreaRule = ['mahiza','afiqah','fatimah','aida'].includes(body.key);
      if (body.userId !== null) {
        const target = (await db.query('SELECT id,role FROM auth_users WHERE id=$1',[body.userId]))[0];
        if (!target) return fail('Rule or agent not found.',404);
        if (isManagedAreaRule && target.role !== 'agent') return fail('Select an account with the Agent role.');
      }
      if (!services.transact) return fail('Assignment update is unavailable.',503);
      const managedAreaMatch=(column:string)=>`EXISTS(SELECT 1 FROM owner_assignment_rules ar CROSS JOIN LATERAL jsonb_array_elements_text(ar.areas) AS a(area) WHERE ar.key IN ('mahiza','afiqah','fatimah','aida') AND (' '||regexp_replace(lower(coalesce(${column},'')),'[^a-z0-9]+',' ','g')||' ') LIKE '% '||a.area||' %')`;
      const results = await services.transact(env,[
        {sql:`WITH old AS MATERIALIZED(SELECT * FROM owner_assignment_rules WHERE key=$1 FOR UPDATE),changed AS(
          UPDATE owner_assignment_rules r SET user_id=$2 FROM old o WHERE r.key=o.key RETURNING r.*),
          logged AS(INSERT INTO owner_listing_events(action,actor_id,actor_name,before_record,after_record)
            SELECT 'assignment_rule',$3,$4,to_jsonb(o),to_jsonb(c) FROM changed c JOIN old o ON c.key=o.key)
          SELECT * FROM changed`,params:[body.key,body.userId,user.id,name]},
        ...(isManagedAreaRule ? [
          {sql:`WITH old AS MATERIALIZED(SELECT * FROM owner_listings WHERE ${managedAreaMatch('location')} OR assigned_agent_id IN (SELECT user_id FROM owner_assignment_rules WHERE key IN ('mahiza','afiqah','fatimah','aida')) FOR UPDATE),changed AS(
            UPDATE owner_listings l SET assigned_agent_id=public.owner_new_agent_for_location(l.location),
              assigned_agent_name=(SELECT coalesce(nullif(u.display_name,''),u.username) FROM auth_users u WHERE u.id=public.owner_new_agent_for_location(l.location)),
              assigned_at=CASE WHEN public.owner_new_agent_for_location(l.location) IS NULL THEN NULL ELSE now() END,
              last_agent_activity_at=NULL,version=o.version+1,updated_at=now(),updated_by_name=$1
            FROM old o WHERE l.id=o.id AND (l.assigned_agent_id IS DISTINCT FROM public.owner_new_agent_for_location(l.location)
              OR l.assigned_agent_name IS DISTINCT FROM (SELECT coalesce(nullif(u.display_name,''),u.username) FROM auth_users u WHERE u.id=public.owner_new_agent_for_location(l.location))) RETURNING l.*,o.assigned_agent_id AS previous_agent_id,o.assigned_agent_name AS previous_agent_name),
            logged AS(INSERT INTO owner_listing_events(listing_id,action,actor_id,actor_name,note,before_record,after_record)
              SELECT id,'assignment', $2,$1,'Reassigned by Agent area rules',jsonb_build_object('assigned_agent_id',previous_agent_id,'assigned_agent_name',previous_agent_name),to_jsonb(changed) FROM changed)
            SELECT count(*)::int AS count FROM changed`,params:[name,user.id]},
          {sql:`WITH old AS MATERIALIZED(SELECT l.* FROM listings l LEFT JOIN owner_listings o ON o.id=l.source_owner_listing_id
              WHERE ${managedAreaMatch('l.location')}
                OR l.assigned_agent_user_id IN (SELECT user_id FROM owner_assignment_rules WHERE key IN ('mahiza','afiqah','fatimah','aida'))
                OR o.assigned_agent_id IN (SELECT user_id FROM owner_assignment_rules WHERE key IN ('mahiza','afiqah','fatimah','aida')) FOR UPDATE OF l),changed AS(
            UPDATE listings l SET assigned_agent_user_id=coalesce(o.assigned_agent_id,public.owner_new_agent_for_location(l.location)),
              version=l.version+1,updated_by_user_id=$2::text,updated_by_name=$1,last_updated_at=now()
            FROM old b LEFT JOIN owner_listings o ON o.id=b.source_owner_listing_id
            WHERE l.id=b.id AND l.assigned_agent_user_id IS DISTINCT FROM coalesce(o.assigned_agent_id,public.owner_new_agent_for_location(l.location)) RETURNING l.*,b.assigned_agent_user_id AS previous_agent_id),
            logged AS(INSERT INTO listing_audit_logs(listing_id,action,changed_fields,user_uid,user_name)
              SELECT id,'assignment',jsonb_build_object('assignedAgentUserId',previous_agent_id,'after',to_jsonb(changed))::text,$2::text,$1 FROM changed)
            SELECT count(*)::int AS count FROM changed`,params:[name,user.id]},
        ] : []),
      ]);
      const changedRule=results[0]?.[0];
      return changedRule ? json({success:true,data:changedRule}) : fail('Rule not found.',404);
    }
    if(action==='contact-history'){
      if(method!=='GET')return fail('Method not allowed.',405);
      return new Response(await readOwnerContactHistoryResponse(db,agent?user.id:undefined),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
    }
    if (method === "GET" && !action) {
      const payload=await readOwnerListingsResponse(db,agent?user.id:undefined,id);
      if(id&&JSON.parse(payload).data.length===0)return fail('Owner listing not found.',404);
      return new Response(payload,{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
    }
    if (action === "history" && id && method === "GET")
      return json({
        success: true,
        data: await db.query(
          `SELECT e.id,e.action,e.actor_name AS "actorName",e.note,e.created_at AS "createdAt",e.before_record->>'assigned_agent_name' AS "previousAgent",e.after_record->>'assigned_agent_name' AS "assignedAgent",e.after_record->>'seeding_status' AS "seedingStatus",e.after_record->>'status' AS status FROM owner_listing_events e WHERE e.listing_id=$1 AND ($2 OR NOT $3 OR EXISTS(SELECT 1 FROM owner_listings o WHERE o.id=e.listing_id AND o.assigned_agent_id=$4)) ORDER BY e.id DESC LIMIT 200`,
          [id,admin,agent,user.id],
        ),
      });
    if (!["POST", "PATCH", "DELETE"].includes(method))
      return fail("Method not allowed.", 405);
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body))
      return fail("Invalid request.");
    if (method === "POST" && !id && !action) {
      let input;
      try {
        input = validateOwnerListing(body);
      } catch (e) {
        return fail((e as Error).message);
      }
      if(agent){
        const assignment=(await db.query('SELECT public.owner_new_agent_for_location($1) AS id',[input.location||'']))[0]?.id;
        if(Number(assignment)!==user.id)return fail('You can only add owner listings in your assigned area.',403);
      }
      if (input.status === 'Listed' && !input.transactionType) return fail('Select Rental or Subsale Direct Listing before marking this property Listed.');
      const rows = await db.query(
        `WITH assignment AS (SELECT public.owner_new_agent_for_location($9) AS agent_id),changed AS (INSERT INTO owner_listings(owner_name,no_tel,property_name,property_type,property_price,status,updated_by_name,property_link,location,transaction_type,assigned_agent_id,assigned_agent_name,assigned_at) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,a.agent_id,(SELECT coalesce(nullif(u.display_name,''),u.username) FROM auth_users u WHERE u.id=a.agent_id),CASE WHEN a.agent_id IS NULL THEN NULL ELSE now() END FROM assignment a RETURNING *) ${input.status === 'Listed' ? ownerPromotionCtes('$11', '$7', false) : ''} SELECT ${ownerColumns} FROM changed`,
        [
          input.ownerName,
          input.noTel,
          input.propertyName,
          input.propertyType,
          input.propertyPrice,
          input.status,
          name,
          input.propertyLink || "",
          input.location || null,
          input.transactionType || null,
          ...(input.status === 'Listed' ? [user.id] : []),
        ],
      );
      return json({ success: true, data: rows[0] }, 201);
    }
    if (!id) return fail("Listing ID is required.");
    if (!Number.isInteger(body.version) || body.version < 1)
      return fail(
        "Refresh this listing before saving. A current version is required.",
        428,
      );
    const paramsSql: any[] = [id, body.version, user.id, name, admin];
    const param = (value: unknown) => {
      paramsSql.push(value);
      return "$" + paramsSql.length;
    };
    const sets: string[] = [];
    let note: string | null = null,
      kind = "update";
    if (action === "assignment" && method === "POST") {
      if (!admin) return fail("Only Admin can reassign owner listings.", 403);
      let target: string;
      if (body.agentId === "auto")
        target = "public.owner_agent_for_location(o.location)";
      else if (body.agentId === null) target = "NULL::integer";
      else if (Number.isSafeInteger(body.agentId) && body.agentId > 0) {
        if (
          !(
            await db.query("SELECT id FROM auth_users WHERE id=$1", [
              body.agentId,
            ])
          ).length
        )
          return fail("Agent account not found.", 404);
        target = param(body.agentId);
      } else return fail("Select an agent or use the location rule.");
      sets.push(
        `assigned_agent_id=${target}`,
        `assigned_agent_name=(SELECT coalesce(nullif(display_name,''),username) FROM auth_users WHERE id=${target})`,
        `assigned_at=CASE WHEN ${target} IS NULL THEN NULL ELSE now() END`,
        "last_agent_activity_at=NULL",
      );
      kind = "assignment";
    } else if (action === "activity" && method === "PATCH") {
      if (body.seedingStatus !== undefined) {
        if (body.seedingStatus !== null && !OWNER_SEEDING_STAGES.includes(body.seedingStatus))
          return fail("Select IFU1, IFU2, IFU3, Contacted or Invalid link.");
        sets.push("seeding_status=" + param(body.seedingStatus));
      }
      if (body.status !== undefined) {
        if (!OWNER_STATUSES.includes(body.status))
          return fail("Invalid status.");
        sets.push("status=" + param(body.status));
      }
      if (body.note !== undefined) {
        if (
          typeof body.note !== "string" ||
          !body.note.trim() ||
          body.note.trim().length > 4000
        )
          return fail("Follow-up note must contain 1-4000 characters.");
        note = body.note.trim();
      }
      if (!sets.length && !note)
        return fail("Add a follow-up note or change a stage or status.");
      kind = "activity";
    } else if (!action && method === "PATCH") {
      let input;
      try {
        input = validateOwnerListing(body);
      } catch (e) {
        return fail((e as Error).message);
      }
      const fields: Record<string, unknown> = {
        owner_name: input.ownerName,
        no_tel: input.noTel,
        property_name: input.propertyName,
        property_type: input.propertyType,
        property_price: input.propertyPrice,
        status: input.status,
      };
      if (input.propertyLink !== undefined)
        fields.property_link = input.propertyLink;
      if (input.location !== undefined) fields.location = input.location;
      for (const [key, value] of Object.entries(fields))
        sets.push(key + "=" + param(value));
      if (input.location !== undefined) {
        const locationValue=param(input.location);
        const routed=`public.owner_new_agent_for_location(${locationValue})`;
        const wasManaged=`o.assigned_agent_id IN (SELECT user_id FROM owner_assignment_rules WHERE key IN ('mahiza','afiqah','fatimah','aida'))`;
        const nextId=`CASE WHEN ${routed} IS NOT NULL THEN ${routed} WHEN ${wasManaged} THEN NULL ELSE o.assigned_agent_id END`;
        sets.push(`assigned_agent_id=${nextId}`);
        sets.push(`assigned_agent_name=(SELECT coalesce(nullif(u.display_name,''),u.username) FROM auth_users u WHERE u.id=${nextId})`);
        sets.push(`assigned_at=CASE WHEN ${nextId} IS DISTINCT FROM o.assigned_agent_id THEN CASE WHEN ${nextId} IS NULL THEN NULL ELSE now() END ELSE o.assigned_at END`);
      }
    } else if (!action && method === "DELETE") {
      if (!admin) return fail("Only Admin can delete owner listings.", 403);
      kind = "delete";
    } else return fail("Method not allowed.", 405);
    let categoryGuard = 'TRUE', categoryChangedCheck = 'FALSE';
    if (kind === 'activity' || kind === 'update') {
      if (body.transactionType !== undefined && body.transactionType !== null && !['rent','sale'].includes(body.transactionType)) return fail('Select Rental or Subsale Direct Listing.');
      const selectedType = param(body.transactionType || null);
      // A known source category cannot be overridden by a client selection.
      const effectiveType = `CASE WHEN o.transaction_type IN ('rent','sale') THEN o.transaction_type ELSE coalesce(${selectedType}::text,o.transaction_type) END`;
      categoryChangedCheck = `o.transaction_type IS DISTINCT FROM (${effectiveType})`;
      sets.push(`transaction_type=${effectiveType}`);
      if (body.status === 'Listed') categoryGuard = `(o.status='Listed' OR (${effectiveType}) IN ('rent','sale'))`;
    }
    const noteParam = param(note);
    let changedCheck = "TRUE";
    if (kind === "activity") {
      const checks: string[] = [];
      if (body.seedingStatus !== undefined)
        checks.push(
          "o.seeding_status IS DISTINCT FROM " + param(body.seedingStatus),
        );
      if (body.status !== undefined)
        checks.push("o.status IS DISTINCT FROM " + param(body.status));
      if (body.transactionType) checks.push(categoryChangedCheck);
      changedCheck = `(${noteParam}::text IS NOT NULL${checks.length ? " OR " + checks.join(" OR ") : ""})`;
    }
    if (kind !== "assignment" && kind !== "delete") {
      const statusChanged =
        kind !== "activity" && body.status !== undefined
          ? "o.status IS DISTINCT FROM " + param(body.status)
          : "FALSE";
      sets.push(
        `last_agent_activity_at=CASE WHEN o.assigned_agent_id=$3 AND (${kind === "activity" ? changedCheck : statusChanged}) THEN now() ELSE o.last_agent_activity_at END`,
      );
    }
    if (kind !== "delete")
      sets.push(
        "version=o.version+1",
        "updated_at=now()",
        "updated_by_name=$4",
      );
    const permission = "($5 OR o.assigned_agent_id=$3)";
    const mutation =
      kind === "delete"
        ? `DELETE FROM owner_listings l USING old o WHERE l.id=o.id AND l.version=$2 AND o.version=$2 AND $5 RETURNING l.*`
        : `UPDATE owner_listings l SET ${sets.join(",")} FROM old o WHERE l.id=o.id AND l.version=$2 AND o.version=$2 AND ${permission} AND ${changedCheck} AND ${categoryGuard} RETURNING l.*`;
    const rows = await db.query(
      `WITH old AS MATERIALIZED(SELECT * FROM owner_listings WHERE id=$1 FOR UPDATE),changed AS(${mutation}),logged AS(INSERT INTO owner_listing_events(listing_id,action,actor_id,actor_name,note,before_record,after_record) SELECT ${kind === "delete" ? "NULL" : "c.id"},'${kind}',$3,$4,${noteParam},to_jsonb(o),${kind === "delete" ? "NULL" : "to_jsonb(c)"} FROM changed c JOIN old o ON c.id=o.id) ${kind==='assignment'?ownerAssignmentSyncCtes('$3','$4'):''} ${(kind === 'update' || kind === 'activity') && OWNER_STATUSES.includes(body.status) ? ownerPromotionCtes('$3','$4',true) : ''} SELECT ${ownerColumns} FROM changed`,
      paramsSql,
    );
    if (rows[0]) return json({ success: true, data: rows[0] });
    const current = (
      await db.query(
        "SELECT version,assigned_agent_id,status,transaction_type FROM owner_listings WHERE id=$1",
        [id],
      )
    )[0];
    if (!current) return fail("Owner listing not found.", 404);
    if (!admin && current.assigned_agent_id !== user.id)
      return fail(
        "Only the assigned agent or Admin can update this owner listing.",
        403,
      );
    if (current.version !== body.version)
      return fail(
        "This listing changed. Refresh and review before saving again.",
        409,
      );
    if (body.status === 'Listed' && current.status !== 'Listed' && !['rent','sale'].includes(current.transaction_type as string) && !body.transactionType) return fail('Select Rental or Subsale Direct Listing before marking this property Listed.');
    return fail(
      "No change recorded. Add a note or choose a different stage/status.",
    );
  } catch (e) {
    return fail(
      e instanceof SyntaxError
        ? "Invalid JSON."
        : "Unable to access owner listings. Please try again.",
      e instanceof SyntaxError ? 400 : 500,
    );
  }
}
