CREATE TABLE orchid_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_id text NOT NULL,
  source_msg text NOT NULL,
  request text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('order','note','time')),
  requested_at timestamptz,
  received_at timestamptz NOT NULL,
  owner_id uuid REFERENCES users(id) ON DELETE SET NULL,
  feasible boolean NOT NULL DEFAULT false, sample_check text, time_check text, checked_at timestamptz,
  verified_at timestamptz, verified_code text, dispatch_id uuid, draft_id uuid,
  outcome text CHECK (outcome IN ('confirmed','declined','handled')),
  reply_id bigint, final_code text, reason text,
  revision integer NOT NULL DEFAULT 0,
  history jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,channel_id,thread_id,source_msg),
  CHECK (outcome IS NULL OR (reply_id IS NOT NULL AND checked_at IS NOT NULL)),
  CHECK (outcome IS DISTINCT FROM 'confirmed' OR (kind='order' AND final_code IS NOT NULL))
);
CREATE INDEX orchid_followups_queue ON orchid_followups(workspace_id,channel_id,received_at) WHERE outcome IS NULL;
ALTER TABLE orchid_followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE orchid_followups FORCE ROW LEVEL SECURITY;
CREATE POLICY ws_isolation ON orchid_followups
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON orchid_followups TO penai_app;
