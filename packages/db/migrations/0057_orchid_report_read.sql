-- Dedicated, opt-in read access to exactly two report sources. No grants by default.
CREATE TABLE orchid_report_sources (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  group_key text NOT NULL CHECK (group_key IN ('work','five_minute')),
  channel_id uuid NOT NULL REFERENCES channels(id),
  thread_id text NOT NULL CHECK (thread_id ~ '^[0-9]{1,30}$'),
  expected_name text NOT NULL,
  PRIMARY KEY(workspace_id,group_key),
  CHECK ((group_key='work' AND expected_name='Bao Cao Cong Viec HCM') OR
    (group_key='five_minute' AND expected_name='Kế Hoạch 5 phút Làm Việc'))
);
CREATE TABLE orchid_report_readers (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  allow_media boolean NOT NULL DEFAULT false,
  PRIMARY KEY(workspace_id,user_id)
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orchid_report_sources','orchid_report_readers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid) WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid)',t);
    -- Provisioned by an administrator; the MCP application cannot widen this policy.
    EXECUTE format('GRANT SELECT ON %I TO penai_app',t);
  END LOOP;
END $$;
