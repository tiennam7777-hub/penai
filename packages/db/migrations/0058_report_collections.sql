-- Add collection-scoped source pins; preserve the pilot tables for rollback.
CREATE TABLE report_read_sources (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  collection text NOT NULL CHECK (collection IN ('orchids','dlog')),
  group_key text NOT NULL,
  channel_id uuid REFERENCES channels(id),
  thread_id text CHECK (thread_id ~ '^[0-9]{1,30}$'),
  expected_name text NOT NULL CHECK (length(expected_name)>0),
  PRIMARY KEY(workspace_id,collection,group_key),
  CHECK ((collection='orchids' AND group_key IN ('work','five_minute','attendance','transfers','hanoi_work','issues'))
    OR (collection='dlog' AND group_key IN ('work','five_minute','damaged_plants','attendance','issues'))),
  CHECK ((channel_id IS NULL) = (thread_id IS NULL))
);
CREATE TABLE report_readers (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  collection text NOT NULL CHECK (collection IN ('orchids','dlog')),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  allow_media boolean NOT NULL DEFAULT false,
  PRIMARY KEY(workspace_id,collection,user_id)
);
INSERT INTO report_read_sources(workspace_id,collection,group_key,channel_id,thread_id,expected_name)
  SELECT workspace_id,'orchids',group_key,channel_id,thread_id,expected_name FROM orchid_report_sources;
INSERT INTO report_readers(workspace_id,collection,user_id,allow_media)
  SELECT workspace_id,'orchids',user_id,allow_media FROM orchid_report_readers;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['report_read_sources','report_readers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id = NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid) WITH CHECK (workspace_id = NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid)',t);
    EXECUTE format('GRANT SELECT ON %I TO penai_app',t);
  END LOOP;
END $$;
