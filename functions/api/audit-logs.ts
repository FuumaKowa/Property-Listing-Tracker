import { getDb, getErrorMessage, json, PagesEnv } from './_db';
import { authError, AuthEnv, getSessionUser } from './_auth';

export const onRequestGet = async ({ env, request }: { env: AuthEnv; request: Request }) => {
  try {
    const user = await getSessionUser(request, env);
    if (!user) return authError();
    const listingId = new URL(request.url).searchParams.get('listingId');
    const db = getDb(env);
    const scope = user.role === 'agent';
    const rows = listingId
      ? await db.query(
          `SELECT a.id,a.listing_id AS "listingId",a.action,a.changed_fields AS "changedFields",a.user_name AS "userName",a.user_email AS "userEmail",a.user_uid AS "userUid",a.timestamp FROM listing_audit_logs a WHERE a.listing_id=$1 AND (NOT $2::boolean OR EXISTS(SELECT 1 FROM listings l WHERE l.id=a.listing_id AND l.assigned_agent_user_id=$3)) ORDER BY a.timestamp DESC LIMIT 100`,
          [Number(listingId),scope,user.id]
        )
      : await db.query(
          `SELECT a.id,a.listing_id AS "listingId",a.action,a.changed_fields AS "changedFields",a.user_name AS "userName",a.user_email AS "userEmail",a.user_uid AS "userUid",a.timestamp FROM listing_audit_logs a WHERE NOT $1::boolean OR EXISTS(SELECT 1 FROM listings l WHERE l.id=a.listing_id AND l.assigned_agent_user_id=$2) ORDER BY a.timestamp DESC LIMIT 200`,
          [scope,user.id]
        );

    return json({ success: true, data: rows });
  } catch (error) {
    return json({ success: false, error: getErrorMessage(error) }, 500);
  }
};
