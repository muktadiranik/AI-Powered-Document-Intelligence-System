-- Application roles are provisioned by infra/postgres/init-roles.sh, separately from schema ownership.
GRANT USAGE ON SCHEMA public TO docintel_app, docintel_dispatcher;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO docintel_app;
REVOKE ALL ON _prisma_migrations FROM docintel_app;
REVOKE INSERT, UPDATE, DELETE ON users, organizations, memberships FROM docintel_app;

-- Transaction-local organization context fails closed, including across pooled connections.
DO $$
DECLARE table_name text;
BEGIN
  FOR table_name IN SELECT c.table_name FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.column_name = 'organizationId'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_access ON %I TO docintel_app USING ("organizationId" = NULLIF(current_setting(''app.organization_id'', true), '''')::uuid) WITH CHECK ("organizationId" = NULLIF(current_setting(''app.organization_id'', true), '''')::uuid)', table_name);
  END LOOP;
END $$;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_access ON organizations TO docintel_app
  USING (id = NULLIF(current_setting('app.organization_id', true), '')::uuid);

-- Dispatcher can discover only transport IDs, not documents, financial values or user data.
GRANT SELECT (id, "organizationId", "createdAt", "publishedAt") ON outbox_dispatch_records TO docintel_dispatcher;
CREATE POLICY dispatcher_discovery ON outbox_dispatch_records FOR SELECT TO docintel_dispatcher USING (true);

ALTER TABLE documents ADD CONSTRAINT document_byte_length CHECK ("byteLength" >= 0);
ALTER TABLE artifacts ADD CONSTRAINT artifact_byte_length CHECK ("byteLength" >= 0);
ALTER TABLE source_pages ADD CONSTRAINT page_positive_ordinal CHECK (ordinal > 0);
ALTER TABLE source_sheets ADD CONSTRAINT sheet_positive_ordinal CHECK (ordinal > 0);
ALTER TABLE extraction_versions ADD CONSTRAINT extraction_positive_version CHECK (version > 0);
ALTER TABLE line_items ADD CONSTRAINT line_positive_ordinal CHECK (ordinal > 0);
ALTER TABLE processing_attempts ADD CONSTRAINT attempt_positive_number CHECK (number > 0);
ALTER TABLE field_evidence ADD CONSTRAINT evidence_single_source_kind CHECK ("pageId" IS NULL OR "sheetId" IS NULL);
ALTER TABLE embedding_profiles ADD CONSTRAINT supported_embedding_dimensions CHECK (dimensions BETWEEN 1 AND 2000);
ALTER TABLE search_embeddings ADD CONSTRAINT stored_embedding_dimensions CHECK (vector_dims(embedding) = dimensions);

CREATE FUNCTION check_embedding_profile_dimensions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM embedding_profiles p WHERE p.id = NEW."profileId" AND p."organizationId" = NEW."organizationId" AND p.dimensions = NEW.dimensions) THEN
    RAISE EXCEPTION 'Embedding profile dimensions do not match' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER embedding_profile_dimensions BEFORE INSERT OR UPDATE ON search_embeddings
  FOR EACH ROW EXECUTE FUNCTION check_embedding_profile_dimensions();

CREATE FUNCTION protect_profile_dimensions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.dimensions <> OLD.dimensions AND EXISTS (SELECT 1 FROM search_embeddings e WHERE e."profileId"=OLD.id AND e."organizationId"=OLD."organizationId") THEN
    RAISE EXCEPTION 'Create a new embedding profile to change dimensions' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_profile_dimensions BEFORE UPDATE ON embedding_profiles
  FOR EACH ROW EXECUTE FUNCTION protect_profile_dimensions();

CREATE FUNCTION update_search_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchVector" := to_tsvector('simple'::regconfig, NEW.text);
  RETURN NEW;
END $$;
CREATE TRIGGER search_vector_refresh BEFORE INSERT OR UPDATE OF text ON search_chunks
  FOR EACH ROW EXECUTE FUNCTION update_search_vector();
CREATE INDEX search_chunks_fts ON search_chunks USING gin ("searchVector");
CREATE INDEX search_chunks_tenant_active ON search_chunks ("organizationId", "documentId") WHERE "deletedAt" IS NULL;
-- Start with exact tenant-filtered vector queries. ANN indexes require model/dimension and recall evidence.

CREATE FUNCTION enforce_immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'docintel_app' THEN
    RAISE EXCEPTION 'History is append-only; create a new version' USING ERRCODE = '42501';
  END IF;
  -- Only the offline owner/retention path may purge; ordinary application connections cannot rewrite history.
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['extraction_versions', 'line_items', 'field_evidence', 'validation_findings', 'corrections', 'audit_events', 'reconciliation_results', 'artifacts'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_history BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION enforce_immutable_history()', table_name);
  END LOOP;
END $$;
