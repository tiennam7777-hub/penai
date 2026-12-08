-- Execute between BEGIN and ROLLBACK first, then BEGIN and COMMIT.
-- Membership and exact names verified by live contact sync on 2026-12-08.
DO $$
DECLARE changed integer;
BEGIN
 UPDATE report_read_sources s
 SET channel_id='d75ea0f7-7cac-434f-9d70-4efc62ca919d',
     thread_id=v.thread_id, expected_name=v.expected_name
 FROM (VALUES
   ('work','1369084952800274406','DLOG- Báo Cáo Công Việc'),
   ('attendance','6701278740845849062','DLOG - Off - Đi Trễ'),
   ('issues','394592745181558368','DLOG - Các vấn đề tồn tại phải xử lý')
 ) v(group_key,thread_id,expected_name)
 WHERE s.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
   AND s.collection='dlog' AND s.group_key=v.group_key
   AND s.channel_id IS NULL AND s.thread_id IS NULL
   AND EXISTS (
     SELECT 1 FROM channels c JOIN inbox_threads t ON t.channel_id=c.id
     WHERE c.id='d75ea0f7-7cac-434f-9d70-4efc62ca919d'
       AND c.workspace_id=s.workspace_id AND c.enabled AND c.kind='zalo_personal'
       AND t.thread_id=v.thread_id AND t.name=v.expected_name AND t.kind='group' AND t.is_contact
   );
 GET DIAGNOSTICS changed = ROW_COUNT;
 IF changed<>3 THEN RAISE EXCEPTION 'Expected exactly three new verified source pins, got %',changed; END IF;

 UPDATE channels SET config=jsonb_set(config,'{inbox_history_groups}',
   '["612468670890655078","713658318715430142","1369084952800274406","6701278740845849062","394592745181558368"]'::jsonb)
 WHERE id='d75ea0f7-7cac-434f-9d70-4efc62ca919d'
   AND workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
   AND config->'inbox_history_groups'='["612468670890655078","713658318715430142"]'::jsonb;
 GET DIAGNOSTICS changed = ROW_COUNT;
 IF changed<>1 THEN RAISE EXCEPTION 'History configuration changed concurrently; stop'; END IF;
END $$;

SELECT collection,group_key,thread_id,expected_name FROM report_read_sources
 WHERE workspace_id='b2978901-abc3-4919-b636-d599f986f3c2' AND collection='dlog'
 ORDER BY group_key;
