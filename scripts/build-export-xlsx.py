#!/usr/bin/env python3
"""PM 系统全库数据导出 → Excel 工作簿（xlsx skill 规范：专业字体/冻结首行/列宽自适应/数字日期格式）"""
import sys
from pathlib import Path

import pandas as pd
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

SRC = Path('pm_export')
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else '../Desktop/PM系统数据库导出_20261127.xlsx')

SHEETS = [
    ('01_projects.csv', '01 项目总表'),
    ('02_members.csv', '02 项目成员'),
    ('03_phases.csv', '03 阶段'),
    ('04_tasks.csv', '04 任务'),
    ('05_file_requirements.csv', '05 文件交付条目'),
    ('06_purchase_orders.csv', '06 采购订单'),
    ('07_purchase_requests.csv', '07 采购申请'),
    ('08_expense_claims.csv', '08 报销单'),
    ('09_transitions.csv', '09 状态履历(新引擎)'),
    ('10_dictionaries.csv', '10 基础字典'),
    ('11_external_orgs.csv', '11 客户与供应商'),
]

MONEY_COLS = {'合同金额', '订单金额', '已付金额', '总金额'}
DATE_COLS = {'签约日期', '计划开始', '计划结束', '实际完工', '创建日期', '截止', '开始', '完成',
             '计划到货', '下单日期', '创建', '时间'}
HEADER_FILL = PatternFill('solid', fgColor='1F4E79')
HEADER_FONT = Font(name='微软雅黑', size=10, bold=True, color='FFFFFF')
BODY_FONT = Font(name='微软雅黑', size=10)

INTRO = [
    ('PM 项目管理系统 · 全库数据导出', ''),
    ('', ''),
    ('导出时间', '2026-11-27'),
    ('数据来源', 'pm.hezongji.cn 生产测试库 pm_dev（PostgreSQL 16）'),
    ('导出范围', '11 张业务表共 5300 行（项目/成员/阶段/任务/文件/采购/报销/履历/字典/外部主体）'),
    ('', ''),
    ('⚠ 数据身份说明（重要）', ''),
    ('1. 业务内容', '67 个项目均为 DEMO 演示数据（seed 脚本生成），员工为种子数据；库结构与流转引擎为生产级'),
    ('2. 状态履历', '09 表 5 条为 DataFlow V2 新引擎上线后的真实测试履痕（非演示）'),
    ('3. 用途', '供核对数据库结构覆盖面；真实业务数据待清场导入（等数据源确认）'),
    ('', ''),
    ('工作表导航', ''),
    ('01 项目总表', '67 个项目：编号/名称/状态/合同金额/客户/工期/归档'),
    ('02 项目成员', '424 条成员关系：项目×成员×角色'),
    ('03 阶段', '1240 个阶段：项目流程实例化后的执行单元（状态/负责人/进度/计划实际工期）'),
    ('04 任务', '675 个任务：阶段下的工作项（状态/优先级/负责人/起止）'),
    ('05 文件交付条目', '2737 条交付物清单：文件编号/审核状态/责任人/截止/已传版本数'),
    ('06 采购订单', '14 张订单：状态/供应商/金额/已付/付款笔数/到货批次'),
    ('07 采购申请', '19 份清单：成员提需求→采购分解（状态/行数/处理人）'),
    ('08 报销单', '31 张：状态/金额/明细数'),
    ('09 状态履历', 'DataFlow V2 新增：每次状态变更的 from→to/操作人/原因/来源'),
    ('10 基础字典', '部门13/岗位13/费用分类11/流程模板2'),
    ('11 客户与供应商', '38 个外部主体：客户/供应商/联系人数'),
]

with pd.ExcelWriter(OUT, engine='openpyxl') as xw:
    # 说明页
    ws = xw.book.create_sheet('说明')
    for r, (a, b) in enumerate(INTRO, 1):
        ws.cell(row=r, column=1, value=a).font = Font(name='微软雅黑', size=11, bold=(a.startswith(('PM ', '⚠', '工作表'))))
        c = ws.cell(row=r, column=2, value=b)
        c.font = BODY_FONT
        c.alignment = Alignment(wrap_text=True, vertical='top')
    ws.column_dimensions['A'].width = 22
    ws.column_dimensions['B'].width = 96

    for csv_name, sheet_name in SHEETS:
        df = pd.read_csv(SRC / csv_name, encoding='utf-8', dtype=str, keep_default_na=False)
        # 数值列清洗
        for col in df.columns:
            if col in MONEY_COLS:
                df[col] = pd.to_numeric(df[col], errors='coerce')
        df.to_excel(xw, sheet_name=sheet_name, index=False)
        ws = xw.book[sheet_name]
        ws.freeze_panes = 'A2'
        for cell in ws[1]:
            cell.fill = HEADER_FILL
            cell.font = HEADER_FONT
            cell.alignment = Alignment(horizontal='center', vertical='center')
        # 列宽自适应（中文按 2 计）+ 数字/日期格式
        for j, col in enumerate(df.columns, 1):
            width = max([len(str(col))] + [len(str(v)) for v in df[col].head(300)]) if len(df) else len(str(col))
            width_cn = sum(2 if ord(ch) > 127 else 1 for ch in str(col))
            for v in df[col].head(300):
                width_cn = max(width_cn, sum(2 if ord(ch) > 127 else 1 for ch in str(v)))
            letter = get_column_letter(j)
            ws.column_dimensions[letter].width = min(max(width_cn + 2, 8), 42)
            if col in MONEY_COLS:
                for cell in ws[letter][1:]:
                    if cell.value is not None and str(cell.value) != 'None':
                        cell.number_format = '#,##0.00'
            elif col in DATE_COLS:
                for cell in ws[letter][1:]:
                    if cell.value:
                        cell.number_format = 'yyyy-mm-dd'
        # 正文字体
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                cell.font = BODY_FONT

    xw.book.move_sheet('说明', offset=-(len(xw.book.sheetnames) - 1))
    print(f'OK -> {OUT.resolve()}')
    print('sheets:', ', '.join(xw.book.sheetnames))
