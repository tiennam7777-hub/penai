-- Additive pilot. No legacy channel, agent, grant or scheduler changes.
CREATE TABLE dm_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 kind text NOT NULL CHECK(kind IN ('asset','radar','lead','post','ad')),
 dedup_key text NOT NULL, data jsonb NOT NULL, revision integer NOT NULL DEFAULT 0,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','skipped','manual','published','failed','unknown')),
 approved_snapshot jsonb, approved_by uuid REFERENCES users(id), approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,kind,dedup_key), UNIQUE(workspace_id,id)
);
CREATE TABLE dm_media (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 mime text NOT NULL, sha256 text NOT NULL, bytes bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,sha256), UNIQUE(workspace_id,id)
);
CREATE TABLE dm_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 item_id uuid, actor_id uuid NOT NULL REFERENCES users(id), action text NOT NULL, details jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(workspace_id,item_id) REFERENCES dm_items(workspace_id,id)
);
CREATE INDEX dm_items_queue ON dm_items(workspace_id,kind,status,updated_at);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['dm_items','dm_media','dm_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id=NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid) WITH CHECK (workspace_id=NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid)',t);
  EXECUTE format('GRANT SELECT,INSERT ON %I TO penai_app',t);
 END LOOP;
END $$;
GRANT UPDATE ON dm_items TO penai_app;
