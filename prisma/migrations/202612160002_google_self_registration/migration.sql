-- Open Google registration creates an isolated workspace, never membership in
-- a caller-selected organization. General identity writes remain forbidden.
BEGIN;
CREATE FUNCTION google_account_workspace(google_subject text, profile_name text, signup_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE account_id uuid; workspace_id uuid;
BEGIN
 IF google_subject IS NULL OR length(google_subject) NOT BETWEEN 1 AND 255 THEN RETURN NULL; END IF;
 -- Serialize first sign-ins for a Google subject; no duplicate user/workspace/audit.
 PERFORM pg_advisory_xact_lock(hashtextextended('google-signup:' || google_subject, 0));
 SELECT id INTO account_id FROM public.users
 WHERE issuer='https://accounts.google.com' AND subject=google_subject;
 IF account_id IS NOT NULL THEN
   SELECT "organizationId" INTO workspace_id FROM public.memberships
   WHERE "userId"=account_id AND "revokedAt" IS NULL ORDER BY "createdAt",id LIMIT 1;
   -- Revoked accounts are not recreated or automatically granted replacement access.
   RETURN workspace_id;
 END IF;
 -- Read-only resolution (e.g. bearer authentication) never registers an account.
 IF signup_request IS NULL OR profile_name IS NULL THEN RETURN NULL; END IF;
 IF length(profile_name) NOT BETWEEN 1 AND 200 THEN RETURN NULL; END IF;
 account_id := gen_random_uuid(); workspace_id := gen_random_uuid();
 INSERT INTO public.organizations(id,name) VALUES(workspace_id,'Personal workspace');
 INSERT INTO public.users(id,issuer,subject,"displayName")
 VALUES(account_id,'https://accounts.google.com',google_subject,profile_name);
 INSERT INTO public.memberships(id,"organizationId","userId",role)
 VALUES(gen_random_uuid(),workspace_id,account_id,'admin');
 INSERT INTO public.audit_events(id,"organizationId","actorId","requestId",action,"resourceId",metadata)
 VALUES(gen_random_uuid(),workspace_id,account_id,signup_request,'google_account_registered',account_id,
        '{"provider":"google","workspace":"personal","role":"admin"}'::jsonb);
 RETURN workspace_id;
END $$;
REVOKE ALL ON FUNCTION google_account_workspace(text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION google_account_workspace(text,text,uuid) TO docintel_app;
COMMIT;
