-- Run in a transaction; ROLLBACK verification before COMMIT. Only eight verified pins.
INSERT INTO report_read_sources(workspace_id,collection,group_key,channel_id,thread_id,expected_name)
SELECT 'b2978901-abc3-4919-b636-d599f986f3c2',v.collection,v.group_key,v.channel_id::uuid,v.thread_id,v.expected_name
FROM (VALUES
 ('orchids','work','cdf2a276-fa3d-4fe3-a46b-3ce1162a7678','2452659039206000446','Bao Cao Cong Viec HCM'),
 ('orchids','five_minute','cdf2a276-fa3d-4fe3-a46b-3ce1162a7678','143336074901852362','Kế Hoạch 5 phút Làm Việc'),
 ('orchids','attendance','cdf2a276-fa3d-4fe3-a46b-3ce1162a7678','7714644029979559992','Quản Lý Giờ Làm ( Đi Trễ )'),
 ('orchids','transfers','cdf2a276-fa3d-4fe3-a46b-3ce1162a7678','408707135382373787','Chuyen Hang Qua Lai Giua Cac CN'),
 ('orchids','hanoi_work','cdf2a276-fa3d-4fe3-a46b-3ce1162a7678','3796829152600549766','Báo Cáo Công Việc Hà Nội'),
 ('orchids','issues','cdf2a276-fa3d-4fe3-a46b-3ce1162a7678','5512208674221678408','Các Vấn Đề Tồn tại phải xử lý'),
 ('dlog','five_minute','d75ea0f7-7cac-434f-9d70-4efc62ca919d','713658318715430142','DLOG - Kế Hoạch 5 Phút'),
 ('dlog','damaged_plants','d75ea0f7-7cac-434f-9d70-4efc62ca919d','612468670890655078','DLOG - Hủy cây hư'),
 ('dlog','work',NULL,NULL,'DLOG-Báo Cáo Công Việc'),
 ('dlog','attendance',NULL,NULL,'DLOG-Off-Đi Trễ'),
 ('dlog','issues',NULL,NULL,'DLOG - Các vấn đề Tồn Tại phải xử lý')
) AS v(collection,group_key,channel_id,thread_id,expected_name)
WHERE v.channel_id IS NULL OR EXISTS (
 SELECT 1 FROM channels c JOIN inbox_threads t ON t.channel_id=c.id
 WHERE c.id=v.channel_id::uuid AND c.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
 AND c.enabled AND c.kind='zalo_personal' AND t.thread_id=v.thread_id AND t.name=v.expected_name AND t.kind='group' AND t.is_contact
)
ON CONFLICT(workspace_id,collection,group_key) DO NOTHING;

INSERT INTO report_readers(workspace_id,collection,user_id,allow_media)
SELECT wm.workspace_id,v.collection,u.id,true FROM workspace_members wm JOIN users u ON u.id=wm.user_id
CROSS JOIN (VALUES ('orchids'),('dlog')) v(collection)
WHERE wm.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2' AND u.id='d94dbbf5-5a48-4230-bd6c-1fec8f23c72f'
 AND u.email='tiennam7777@gmail.com' AND u.is_active
ON CONFLICT(workspace_id,collection,user_id) DO NOTHING;

DO $$
BEGIN
 IF (SELECT count(*) FROM report_read_sources WHERE workspace_id='b2978901-abc3-4919-b636-d599f986f3c2')<>11
 THEN RAISE EXCEPTION 'Expected eleven catalog entries'; END IF;
 IF (SELECT count(*) FROM report_read_sources s JOIN channels c ON c.id=s.channel_id
   JOIN inbox_threads t ON t.channel_id=s.channel_id AND t.thread_id=s.thread_id
   WHERE s.workspace_id='b2978901-abc3-4919-b636-d599f986f3c2' AND t.name=s.expected_name AND t.is_contact AND t.kind='group' AND c.enabled)<>8
 THEN RAISE EXCEPTION 'Expected eight verified sources; missing groups must stay unconfigured'; END IF;
 IF (SELECT count(*) FROM report_readers WHERE workspace_id='b2978901-abc3-4919-b636-d599f986f3c2'
   AND user_id='d94dbbf5-5a48-4230-bd6c-1fec8f23c72f' AND allow_media)<>2
 THEN RAISE EXCEPTION 'Expected separate permissions for both collections'; END IF;
END $$;
