-- Separate OAuth audience; existing connections retain their original resource.
ALTER TABLE mcp_oauth_grants ADD COLUMN resource_path text NOT NULL DEFAULT '/mcp';

CREATE TABLE kiotviet_read_permissions (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  branch_ids bigint[] NOT NULL DEFAULT '{}',
  financial boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE TABLE kiotviet_read_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  client_id text NOT NULL,
  tool text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'started',
  row_count integer NOT NULL DEFAULT 0,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX kiotviet_read_audit_recent ON kiotviet_read_audit(workspace_id, created_at DESC);
CREATE TABLE kiotviet_read_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id),
  client_id text NOT NULL,
  grant_id uuid REFERENCES mcp_oauth_grants(id),
  query jsonb NOT NULL,
  policy_hash text NOT NULL,
  connection_hash text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  pass integer NOT NULL DEFAULT 1,
  offset_count integer NOT NULL DEFAULT 0,
  source_total integer,
  matched_count integer NOT NULL DEFAULT 0,
  lease_id uuid,
  lease_until timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX kiotviet_read_jobs_queue ON kiotviet_read_jobs(status, lease_until);
CREATE TABLE kiotviet_read_items (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  job_id uuid NOT NULL REFERENCES kiotviet_read_jobs(id) ON DELETE CASCADE,
  source_id bigint NOT NULL,
  data jsonb NOT NULL,
  row_hash text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  PRIMARY KEY(job_id, source_id)
);
CREATE TABLE kiotviet_read_seen (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  job_id uuid NOT NULL REFERENCES kiotviet_read_jobs(id) ON DELETE CASCADE,
  pass integer NOT NULL,
  source_id bigint NOT NULL,
  PRIMARY KEY(job_id, pass, source_id)
);
CREATE TABLE kiotviet_read_sheets (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id),
  spreadsheet_id text NOT NULL,
  credentials_encrypted text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kiotviet_read_permissions','kiotviet_read_audit','kiotviet_read_jobs','kiotviet_read_items','kiotviet_read_seen','kiotviet_read_sheets'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid) WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'', true), '''')::uuid)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO penai_app', t);
  END LOOP;
END $$;
