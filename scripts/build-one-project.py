#!/usr/bin/env python3
"""DEMO25031 单项目全链 → Excel 档案 + 可复用项目模板 JSON（双交付物）"""
import csv
import io
import json
import sys
from pathlib import Path

import pandas as pd
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

SRC = Path('pm_one')
OUT_XLSX = Path(sys.argv[1] if len(sys.argv) > 1 else '../Desktop/DEMO25031项目全链档案.xlsx')
OUT_TPL = Path(sys.argv[2] if len(sys.argv) > 2 else '../Desktop/项目模板_饮料产线标准交付20阶段.json')

NAMES = [
    ('00_project.json', '项目概况'), ('01_members.json', '项目成员'), ('02_phases.json', '阶段'),
    ('03_tasks.json', '任务'), ('04_catalogs.json', '文件目录'), ('05_requirements.json', '交付物清单'),
    ('06_purchase_requests.json', '采购申请'), ('07_orders.json', '采购订单'), ('08_expenses.json', '报销'),
    ('09_conversations.json', '项目会话'), ('10_template_view.json', '模板视图(阶段×任务×交付物)'),
]
CN = {'code': '编号', 'name': '名称', 'status': '状态', 'priority': '优先级', 'amount': '金额',
      'customer': '客户', 'location': '施工地', 'contractNo': '合同号', 'member': '成员',
      'username': '账号', 'role': '角色', 'title': '头衔', 'phaseCode': '阶段号',
      'ownerJobTitle': '负责人岗位', 'owner': '负责人', 'progress': '进度',
      'checklist': '检查清单', 'assignee': '执行人', 'dueDate': '截止', 'path': '目录路径',
      'kind': '类型', 'itemCount': '条目数', 'required': '必需', 'purpose': '用途',
      'versions': '已传版本', 'requestCode': '清单号', 'requester': '提出人',
      'requestStatus': '状态', 'items': '行数', 'supplier': '供应商', 'paidAmount': '已付',
      'settlementAmount': '结算额', 'payments': '付款笔数', 'arrivals': '到货批次',
      'payee': '报销人', 'totalAmount': '总金额', 'memberCount': '成员数', 'msgCount': '消息数',
      'order': '顺序', 'tasks': '任务清单', 'deliverables': '交付物', 'completedAt': '完成时间',
      'plannedStart': '计划开始', 'plannedEnd': '计划结束', 'actualEnd': '实际完工',
      'signedAt': '签约日期', 'isArchived': '已归档', 'externalProvider': '外部提供方',
      'revision': '修订版', 'expenseDate': '日期', 'desc': '说明', 'category': '分类'}

def load(fn):
    with open(SRC / fn, encoding='utf-8') as f:
        rows = list(csv.reader(f))
    if len(rows) < 2 or not rows[1] or not rows[1][0].strip():
        return []
    try:
        return json.loads(rows[1][0])
    except json.JSONDecodeError as exc:
        print(f'[warn] {fn} JSON 解析失败: {exc}', file=sys.stderr)
        return []

def cn_key(k):
    return CN.get(k, k)

# ══ 交付物①：Excel 全链档案 ══
HEADER_FILL = PatternFill('solid', fgColor='1F4E79')
HEADER_FONT = Font(name='微软雅黑', size=10, bold=True, color='FFFFFF')
BODY = Font(name='微软雅黑', size=10)

with pd.ExcelWriter(OUT_XLSX, engine='openpyxl') as xw:
    # 概况页（键值横排）
    proj = (load('00_project.json') or [{}])[0]
    ws = xw.book.create_sheet('项目档案卡')
    intro = [
        ('DEMO25031 单项目全链档案（模板样本）', ''),
        ('', ''),
        ('项目编号', proj.get('code', '')), ('项目名称', proj.get('name', '')),
        ('状态', proj.get('status', '')), ('合同金额', proj.get('amount', '')),
        ('客户', proj.get('customer', '')), ('施工地', proj.get('location', '')),
        ('签约日期', str(proj.get('signedAt', ''))[:10]), ('计划工期', f"{str(proj.get('plannedStart',''))[:10]} ~ {str(proj.get('plannedEnd',''))[:10]}"),
        ('', ''),
        ('数据范围', '成员/20阶段/59任务/目录树/33交付物/采购链/报销/会话——项目库内全链一屏尽览'),
        ('模板用途', '配套交付：项目模板_饮料产线标准交付20阶段.json（阶段×任务×交付物三层，可复用建新项目）'),
    ]
    for r, (a, b) in enumerate(intro, 1):
        ws.cell(row=r, column=1, value=a).font = Font(name='微软雅黑', size=11, bold=a.startswith(('DEMO', '数据', '模板')))
        ws.cell(row=r, column=2, value=b).font = BODY
    ws.column_dimensions['A'].width = 18
    ws.column_dimensions['B'].width = 92

    for fn, sheet in NAMES[1:]:
        data = load(fn)
        if not data:
            continue
        if sheet == '报销':
            rows = []
            for c in data:
                for it in (c.get('items') or []):
                    rows.append({'状态': c['status'], '报销人': c['payee'], '分类': it.get('category'),
                                 '金额': it.get('amount'), '日期': str(it.get('expenseDate', ''))[:10], '说明': it.get('desc')})
            df = pd.DataFrame(rows)
        elif sheet.startswith('模板视图'):
            rows = []
            for ph in data:
                for t in (ph.get('tasks') or [{}]):
                    rows.append({'阶段号': ph['code'], '阶段名': ph['name'], '顺序': ph['order'],
                                 '负责人岗位': ph.get('ownerJobTitle'), '任务': t.get('title'),
                                 '优先级': t.get('priority')})
                for d in (ph.get('deliverables') or [{}]):
                    rows.append({'阶段号': ph['code'], '阶段名': ph['name'], '顺序': ph['order'],
                                 '负责人岗位': ph.get('ownerJobTitle'),
                                 '交付物': d.get('name'), '文件编号': d.get('code'),
                                 '必需': d.get('required'), '用途': d.get('purpose')})
            df = pd.DataFrame(rows)
        else:
            df = pd.json_normalize(data).rename(columns=cn_key)
            for col in df.columns:
                mask = df[col].map(lambda v: isinstance(v, (list, dict)))
                if bool(mask.any()):
                    df[col] = df[col].where(~mask, df[col].map(lambda v: json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v))
        df.to_excel(xw, sheet_name=sheet, index=False)
        ws = xw.book[sheet]
        ws.freeze_panes = 'A2'
        for cell in ws[1]:
            cell.fill, cell.font = HEADER_FILL, HEADER_FONT
        for j, col in enumerate(df.columns, 1):
            w = sum(2 if ord(c) > 127 else 1 for c in str(col))
            for v in df[col].head(200):
                w = max(w, sum(2 if ord(c) > 127 else 1 for c in str(v)[:40]))
            ws.column_dimensions[get_column_letter(j)].width = min(max(w + 2, 8), 44)
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                cell.font = BODY

# ══ 交付物②：可复用项目模板 JSON ══
tpl_view = load('10_template_view.json')
template = {
    '$schema': 'pm-project-template/v1',
    'name': '饮料产线标准交付流程（20 阶段·完整版）',
    'description': '自 DEMO25031 全链数据沉淀：20 阶段 × 任务分解 × 交付物清单三层结构。'
                   '阶段/交付物与系统 ProcessTemplate 语义对齐（instantiateProject 可直接实例化），'
                   '任务清单为模板增强层（实例化后批量预建任务）。',
    'source': {'project': 'DEMO25031', 'exportedAt': '2026-11-27', 'db': 'pm_dev@pm.hezongji.cn'},
    'stages': [
        {
            'order': ph['order'], 'code': ph['code'], 'name': ph['name'],
            'ownerJobTitle': ph.get('ownerJobTitle'),
            'checklist': ph.get('checklist') or [],
            'tasks': [
                {'title': t['title'], 'priority': t.get('priority') or 'MEDIUM'}
                for t in (ph.get('tasks') or [])
            ],
            'deliverables': [
                {'name': d['name'], 'code': d.get('code'), 'required': d.get('required', True),
                 'purpose': d.get('purpose')}
                for d in (ph.get('deliverables') or [])
            ],
        }
        for ph in tpl_view
    ],
}
with open(OUT_TPL, 'w', encoding='utf-8') as f:
    json.dump(template, f, ensure_ascii=False, indent=2)

stages = template['stages']
print(f'Excel -> {OUT_XLSX.resolve()}')
print(f'模板  -> {OUT_TPL.resolve()}')
print(f'模板：{len(stages)} 阶段 / {sum(len(s["tasks"]) for s in stages)} 任务 / {sum(len(s["deliverables"]) for s in stages)} 交付物')
