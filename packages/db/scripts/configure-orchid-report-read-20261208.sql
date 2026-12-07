-- Explicit pilot scope; use psql -v ON_ERROR_STOP=1. Run inside BEGIN/ROLLBACK first.
INSERT INTO orchid_report_sources(workspace_id,group_key,channel_id,thread_id,expected_name)
SELECT t.workspace_id,v.group_key,t.channel_id,t.thread_id,v.expected_name
FROM (VALUES
  ('work','2452659039206000446','Bao Cao Cong Viec HCM'),
  ('five_minute','143336074901852362','Kế Hoạch 5 phút Làm Việc')
) AS v(group_key,thread_id,expected_name)
JOIN inbox_threads t ON t.thread_id=v.thread_id AND t.name=v.expected_name AND t.kind='group' AND t.is_contact
JOIN channels c ON c.id=t.channel_id AND c.workspace_id=t.workspace_id
WHERE c.id='cdf2a276-fa3d-4fe3-a46b-3ce1162a7678' AND c.kind='zalo_personal' AND c.enabled
  AND t.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
ON CONFLICT(workspace_id,group_key) DO NOTHING;

INSERT INTO orchid_report_readers(workspace_id,user_id,allow_media)
SELECT wm.workspace_id,u.id,true FROM workspace_members wm JOIN users u ON u.id=wm.user_id
WHERE wm.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2' AND u.id='d94dbbf5-5a48-4230-bd6c-1fec8f23c72f'
  AND u.email='tiennam7777@gmail.com' AND u.is_active
ON CONFLICT(workspace_id,user_id) DO NOTHING;

DO $$
BEGIN
  IF (SELECT count(*) FROM orchid_report_sources WHERE workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
    AND channel_id='cdf2a276-fa3d-4fe3-a46b-3ce1162a7678'
    AND ((group_key='work' AND thread_id='2452659039206000446' AND expected_name='Bao Cao Cong Viec HCM')
      OR (group_key='five_minute' AND thread_id='143336074901852362' AND expected_name='Kế Hoạch 5 phút Làm Việc'))) <> 2
  THEN RAISE EXCEPTION 'Expected exactly two verified pilot sources'; END IF;
  IF NOT EXISTS(SELECT 1 FROM orchid_report_readers WHERE workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
    AND user_id='d94dbbf5-5a48-4230-bd6c-1fec8f23c72f' AND allow_media)
  THEN RAISE EXCEPTION 'Expected pilot reader with attachment permission'; END IF;
END $$;
