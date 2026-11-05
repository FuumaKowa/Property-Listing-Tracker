-- Add a durable category-listing owner and narrow automatic routing to four
-- new Agent accounts. The existing global owner insert trigger stays paused.
ALTER TABLE public.listings
  ADD COLUMN assigned_agent_user_id integer REFERENCES public.auth_users(id) ON DELETE SET NULL;
CREATE INDEX listings_assigned_agent_user_idx ON public.listings(assigned_agent_user_id, id);
--> statement-breakpoint
WITH old AS MATERIALIZED (
  SELECT * FROM public.owner_assignment_rules WHERE key IN ('luqman','muz') FOR UPDATE
), changed AS (
  UPDATE public.owner_assignment_rules r
  SET areas = CASE r.key
    WHEN 'luqman' THEN r.areas - 'kota damansara'
    WHEN 'muz' THEN r.areas - 'rawang' - 'puncak alam' - 'sungai buloh'
  END
  FROM old o WHERE r.key=o.key RETURNING r.*
)
INSERT INTO public.owner_listing_events(action,actor_name,note,before_record,after_record)
SELECT 'assignment_rule','Agent area setup','Moved Puncak Alam, Rawang, Sungai Buloh and Kota Damansara to dedicated Agent rules',to_jsonb(o),to_jsonb(c)
FROM changed c JOIN old o ON o.key=c.key;
--> statement-breakpoint
UPDATE public.auth_users SET role='agent'
WHERE lower(username) IN ('mahiza','afiqah','fatimah','aida');
INSERT INTO public.owner_assignment_rules(key,agent_label,areas,user_id) VALUES
 ('mahiza','Mahiza','["puncak alam"]',(SELECT id FROM public.auth_users WHERE lower(username)='mahiza')),
 ('afiqah','Afiqah','["rawang"]',(SELECT id FROM public.auth_users WHERE lower(username)='afiqah')),
 ('fatimah','Fatimah','["sungai buloh"]',(SELECT id FROM public.auth_users WHERE lower(username)='fatimah')),
 ('aida','Aida','["kota damansara"]',(SELECT id FROM public.auth_users WHERE lower(username)='aida'))
ON CONFLICT(key) DO UPDATE SET agent_label=excluded.agent_label,areas=excluded.areas,user_id=excluded.user_id;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.owner_new_agent_for_location(value text) RETURNS integer LANGUAGE sql STABLE AS $$
 WITH matched AS (
   SELECT r.key,r.user_id
   FROM public.owner_assignment_rules r
   WHERE r.key IN ('mahiza','afiqah','fatimah','aida')
     AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(r.areas) a(area)
       WHERE (' ' || regexp_replace(lower(coalesce(value,'')), '[^a-z0-9]+', ' ', 'g') || ' ')
         LIKE '% ' || a.area || ' %')
 )
 SELECT CASE WHEN count(DISTINCT key)=1 THEN min(user_id) END FROM matched
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.owner_agent_for_location(value text) RETURNS integer LANGUAGE sql STABLE AS $$
 WITH matched AS (
   SELECT r.key,r.user_id,
     (r.key IN ('mahiza','afiqah','fatimah','aida')) AS is_new_agent
   FROM public.owner_assignment_rules r
   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(r.areas) a(area)
     WHERE (' ' || regexp_replace(lower(coalesce(value,'')), '[^a-z0-9]+', ' ', 'g') || ' ')
       LIKE '% ' || a.area || ' %')
 ), preferred AS (
   SELECT * FROM matched WHERE is_new_agent
 ), existing AS (
   SELECT * FROM matched WHERE NOT is_new_agent
 )
 SELECT CASE
   WHEN EXISTS (SELECT 1 FROM preferred) THEN
     CASE WHEN (SELECT count(DISTINCT key) FROM preferred)=1 THEN (SELECT min(user_id) FROM preferred) END
   ELSE CASE WHEN (SELECT count(DISTINCT key) FROM existing)=1 THEN (SELECT min(user_id) FROM existing) END
 END
$$;
--> statement-breakpoint
-- Move existing owner rows in the four managed areas onto their new accounts.
WITH old AS MATERIALIZED (
  SELECT * FROM public.owner_listings o
  WHERE EXISTS (SELECT 1 FROM public.owner_assignment_rules r
    WHERE r.key IN ('mahiza','afiqah','fatimah','aida')
      AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(r.areas) a(area)
        WHERE (' ' || regexp_replace(lower(coalesce(o.location,'')), '[^a-z0-9]+', ' ', 'g') || ' ')
          LIKE '% ' || a.area || ' %'))
  FOR UPDATE
), changed AS (
  UPDATE public.owner_listings l
  SET assigned_agent_id=public.owner_new_agent_for_location(l.location),
      assigned_agent_name=(SELECT coalesce(nullif(u.display_name,''),u.username)
        FROM public.auth_users u WHERE u.id=public.owner_new_agent_for_location(l.location)),
      assigned_at=CASE WHEN public.owner_new_agent_for_location(l.location) IS NULL THEN NULL ELSE now() END,
      last_agent_activity_at=NULL,version=o.version+1,updated_at=now(),updated_by_name='Area assignment migration'
  FROM old o
  WHERE l.id=o.id
    AND l.assigned_agent_id IS DISTINCT FROM public.owner_new_agent_for_location(l.location)
  RETURNING l.*,o.assigned_agent_id AS previous_agent_id,o.assigned_agent_name AS previous_agent_name
)
INSERT INTO public.owner_listing_events(listing_id,action,actor_name,note,before_record,after_record)
SELECT id,'assignment','Area assignment migration','Assigned by Puncak Alam, Rawang, Sungai Buloh or Kota Damansara area rule',
  jsonb_build_object('assigned_agent_id',previous_agent_id,'assigned_agent_name',previous_agent_name),to_jsonb(changed)
FROM changed;
--> statement-breakpoint
-- Existing owner-derived listings inherit the durable account assignment.
WITH changed AS (
  UPDATE public.listings l SET assigned_agent_user_id=o.assigned_agent_id
  FROM public.owner_listings o
  WHERE l.source_owner_listing_id=o.id
    AND l.assigned_agent_user_id IS DISTINCT FROM o.assigned_agent_id
  RETURNING l.*
)
INSERT INTO public.listing_audit_logs(listing_id,action,changed_fields,user_uid,user_name)
SELECT id,'assignment_migration',jsonb_build_object('assignedAgentUserId',assigned_agent_user_id)::text,'system','Agent area setup'
FROM changed;
