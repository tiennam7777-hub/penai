-- Independent work management module. No legacy data or permissions are modified.
CREATE TABLE ow_settings (
 workspace_id uuid PRIMARY KEY REFERENCES workspaces(id),
 enabled boolean NOT NULL DEFAULT false,
 reminders_enabled boolean NOT NULL DEFAULT false,
 channel_id uuid,
 generated_through date,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ow_branches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 name text NOT NULL, active boolean NOT NULL DEFAULT true, UNIQUE(workspace_id,id)
);
CREATE TABLE ow_people (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 user_id uuid NOT NULL REFERENCES users(id), name text NOT NULL,
 level text NOT NULL CHECK(level IN ('owner','supervisor','manager','employee')),
 manager_id uuid, zalo_uid text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true,
 mcp_read boolean NOT NULL DEFAULT false,
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,user_id),
 FOREIGN KEY(workspace_id,manager_id) REFERENCES ow_people(workspace_id,id)
);
CREATE TABLE ow_assignments (
 workspace_id uuid NOT NULL REFERENCES workspaces(id), person_id uuid NOT NULL, branch_id uuid NOT NULL,
 title text NOT NULL, PRIMARY KEY(workspace_id,person_id,branch_id,title),
 FOREIGN KEY(workspace_id,person_id) REFERENCES ow_people(workspace_id,id),
 FOREIGN KEY(workspace_id,branch_id) REFERENCES ow_branches(workspace_id,id)
);
CREATE TABLE ow_templates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,id)
 ,source_key text, UNIQUE(workspace_id,source_key)
);
CREATE TABLE ow_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 template_id uuid NOT NULL, version integer NOT NULL, effective_from date NOT NULL,
 data jsonb NOT NULL, created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id), UNIQUE(template_id,version), UNIQUE(template_id,effective_from),
 FOREIGN KEY(workspace_id,template_id) REFERENCES ow_templates(workspace_id,id)
);
CREATE TABLE ow_tasks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 template_id uuid NOT NULL, version_id uuid NOT NULL, person_id uuid NOT NULL, branch_id uuid NOT NULL,
 reviewer_id uuid, work_date date NOT NULL, snapshot jsonb NOT NULL,
 starts_at timestamptz NOT NULL, due_at timestamptz NOT NULL, review_due_at timestamptz,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','submitted','rework','complete','exempt')),
 round integer NOT NULL DEFAULT 0 CHECK(round>=0), submitted_at timestamptz, completed_at timestamptz,
 ever_late boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,id),
 occurrence_key text NOT NULL DEFAULT '',
 UNIQUE(template_id,person_id,branch_id,work_date,occurrence_key),
 FOREIGN KEY(workspace_id,template_id) REFERENCES ow_templates(workspace_id,id),
 FOREIGN KEY(workspace_id,version_id) REFERENCES ow_versions(workspace_id,id),
 FOREIGN KEY(workspace_id,person_id) REFERENCES ow_people(workspace_id,id),
 FOREIGN KEY(workspace_id,reviewer_id) REFERENCES ow_people(workspace_id,id),
 FOREIGN KEY(workspace_id,branch_id) REFERENCES ow_branches(workspace_id,id), CHECK(due_at>=starts_at)
);
CREATE INDEX ow_tasks_queue ON ow_tasks(workspace_id,status,due_at);
CREATE INDEX ow_tasks_person ON ow_tasks(workspace_id,person_id,work_date,id);
CREATE TABLE ow_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 task_id uuid, actor_id uuid REFERENCES users(id), kind text NOT NULL, data jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,task_id) REFERENCES ow_tasks(workspace_id,id)
);
CREATE TABLE ow_evidence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 task_id uuid NOT NULL, round integer NOT NULL, kind text NOT NULL CHECK(kind IN ('initial','inspection','correction')),
 actor_id uuid NOT NULL REFERENCES users(id), mime text NOT NULL, bytes bytea NOT NULL, sha256 text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(task_id,round,kind,sha256),
 FOREIGN KEY(workspace_id,task_id) REFERENCES ow_tasks(workspace_id,id)
);
CREATE TABLE ow_exceptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 person_id uuid NOT NULL, branch_id uuid, from_date date NOT NULL, to_date date NOT NULL,
 kind text NOT NULL CHECK(kind IN ('off','leave','substitute','shift')), substitute_id uuid,
 start_time text, due_time text, reason text NOT NULL CHECK(length(trim(reason))>0),
 created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), CHECK(to_date>=from_date),
 FOREIGN KEY(workspace_id,person_id) REFERENCES ow_people(workspace_id,id),
 FOREIGN KEY(workspace_id,substitute_id) REFERENCES ow_people(workspace_id,id),
 FOREIGN KEY(workspace_id,branch_id) REFERENCES ow_branches(workspace_id,id)
);
CREATE TABLE ow_reminders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces(id),
 task_id uuid NOT NULL, round integer NOT NULL, phase text NOT NULL, level integer NOT NULL,
 recipient_id uuid NOT NULL, channel_id uuid, uid text NOT NULL, message text NOT NULL,
 status text NOT NULL DEFAULT 'claimed' CHECK(status IN ('claimed','sent','failed','unknown','cancelled')),
 message_ids jsonb, error text, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
 UNIQUE(task_id,round,phase,level,recipient_id),
 FOREIGN KEY(workspace_id,task_id) REFERENCES ow_tasks(workspace_id,id),
 FOREIGN KEY(workspace_id,recipient_id) REFERENCES ow_people(workspace_id,id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['ow_settings','ow_branches','ow_people','ow_assignments','ow_templates','ow_versions','ow_tasks','ow_events','ow_evidence','ow_exceptions','ow_reminders'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY ws_isolation ON %I USING (workspace_id=NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid) WITH CHECK (workspace_id=NULLIF(current_setting(''app.workspace_id'',true),'''')::uuid)',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON %I TO penai_app',t);
 END LOOP;
END $$;
REVOKE UPDATE ON ow_versions,ow_events,ow_evidence,ow_exceptions FROM penai_app;
GRANT DELETE ON ow_assignments TO penai_app;
