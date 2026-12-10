"""Read V1 without changing it; generate review-only seed data with provenance.
Usage: python scripts/import-orchids-checklist-v1.py <source.xlsx>
openpyxl is needed only on the developer machine, never on the PenAI server.
"""
import sys, json, hashlib, re
from pathlib import Path
import openpyxl

source = Path(sys.argv[1])
digest = hashlib.sha256(source.read_bytes()).hexdigest()
book = openpyxl.load_workbook(source, read_only=True, data_only=True)
sheet = book['Danh mục checklist']
rows = []
for index, cells in enumerate(sheet.iter_rows(min_row=2, values_only=True), 2):
    code, title, cycle, deadline, standard, evidence, reviewer, basis = cells[:8]
    if not code:
        continue
    assert re.fullmatch(r'OW-\d{2}-\d{2}', code), (index, code)
    time_match = re.search(r'\d{2}:\d{2}', deadline)
    time = time_match[0] if time_match else '17:00'
    day_match = re.search(r'Thứ (\d)', deadline)
    weekdays = [int(day_match[1])-1] if day_match else [0] if 'Chủ nhật' in deadline else [1]
    rows.append(dict(name=standard, content=standard, standard=standard,
                     titles=[title], cycle={'Ngày':'daily','Tuần':'weekly','Tháng':'monthly'}.get(cycle,'once'),
                     manual_only=cycle not in ('Ngày','Tuần','Tháng'), weekdays=weekdays,
                     start_time='00:00', due_time=time, photo_required=False, approval_required=True,
                     source=dict(code=code, sheet=sheet.title, row=index, file_sha256=digest,
                                 cycle=cycle, deadline=deadline, evidence=evidence, reviewer=reviewer, basis=basis)))
assert len({r['source']['code'] for r in rows}) == len(rows)
branches=sorted({r[1] for r in book['Mẫu theo dõi ngày'].iter_rows(min_row=2,values_only=True) if len(r)>1 and r[1]})
result=dict(source_file=source.name, source_sha256=digest, branches=branches,
            guidance=[list(r) for r in book['Hướng dẫn PenAI'].iter_rows(values_only=True)],
            count=len(rows), titles=sorted({r['titles'][0] for r in rows}), templates=rows,
            policy='Import inactive. Owner must review deadlines, photo requirement, reviewer and assignments before activation. No employee names or UID are present in source.')
out=Path(__file__).resolve().parents[1]/'apps/server/src/orchids-work-seed.json'
out.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(dict(count=len(rows),branches=branches,titles=len(result['titles']),sha256=digest),ensure_ascii=False))
