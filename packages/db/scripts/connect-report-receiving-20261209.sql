-- Run inside BEGIN/ROLLBACK before BEGIN/COMMIT. Existing reader permissions only.
DO $$
DECLARE changed integer;
BEGIN
 INSERT INTO report_read_sources(workspace_id,collection,group_key,channel_id,thread_id,expected_name)
 SELECT c.workspace_id,'orchids','receiving',c.id,t.thread_id,t.name
 FROM channels c JOIN inbox_threads t ON t.channel_id=c.id
 WHERE c.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
   AND c.id='cdf2a276-fa3d-4fe3-a46b-3ce1162a7678' AND c.kind='zalo_personal' AND c.enabled
   AND t.thread_id='6168644680348410540' AND t.name='Nhan hang - lay hang - lay hoa'
   AND t.kind='group' AND t.is_contact
   AND EXISTS (SELECT 1 FROM report_readers r WHERE r.workspace_id=c.workspace_id AND r.collection='orchids'
     AND r.user_id='d94dbbf5-5a48-4230-bd6c-1fec8f23c72f')
 ON CONFLICT(workspace_id,collection,group_key) DO NOTHING;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>1 THEN RAISE EXCEPTION 'Expected one verified new receiving source; got %',changed; END IF;
END $$;
SELECT collection,group_key,thread_id,expected_name FROM report_read_sources
 WHERE workspace_id='b2978901-abc3-4919-b636-d599f986f3c2' AND collection='orchids' ORDER BY group_key;
