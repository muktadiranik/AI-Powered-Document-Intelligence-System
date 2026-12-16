-- Bind only a pre-provisioned, organization-authorized invitation to a verified
-- Google subject. The API has no general write permission on users/memberships.
BEGIN;
CREATE FUNCTION claim_google_invitation(org uuid, invited_email text, google_subject text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE candidate uuid;
BEGIN
 IF org IS DISTINCT FROM nullif(current_setting('app.organization_id', true),'')::uuid
    OR length(google_subject) NOT BETWEEN 1 AND 255 THEN RETURN NULL; END IF;
 SELECT u.id INTO candidate FROM public.users u
 WHERE u.issuer='google-invitation' AND u.subject=lower(invited_email)
 AND EXISTS (SELECT 1 FROM public.memberships m WHERE m."userId"=u.id AND m."organizationId"=org AND m."revokedAt" IS NULL)
 FOR UPDATE;
 IF candidate IS NULL THEN RETURN NULL; END IF;
 -- Never merge distinct identity records or rebind an existing Google account.
 IF EXISTS(SELECT 1 FROM public.users WHERE issuer='https://accounts.google.com' AND subject=google_subject) THEN RETURN NULL; END IF;
 UPDATE public.users SET issuer='https://accounts.google.com',subject=google_subject WHERE id=candidate AND issuer='google-invitation';
 RETURN candidate;
EXCEPTION WHEN unique_violation THEN RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION claim_google_invitation(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_google_invitation(uuid,text,text) TO docintel_app;
COMMIT;
