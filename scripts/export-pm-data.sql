-- PM 系统全库业务数据导出（DataFlow V2 · 2026-11-27）
-- 每个视图一个 CSV，业务视角中文无关（表头英文字段名，Excel 层再中文化）

\set ON_ERROR_STOP on
\! mkdir -p /tmp/pm_export

-- ① 项目总表（含客户名）
\copy (SELECT p.code AS 项目编号, p.name AS 项目名称, p.status AS 状态,
  CASE p.priority WHEN 'HIGH' THEN '高' WHEN 'URGENT' THEN '紧急' WHEN 'LOW' THEN '低' ELSE '中' END AS 优先级,
  p.amount AS 合同金额, c.name AS 客户, p.location AS 施工地, p."contractNo" AS 客户合同号,
  p."signedAt"::date AS 签约日期, p."plannedStart"::date AS 计划开始, p."plannedEnd"::date AS 计划结束,
  p."actualEnd"::date AS 实际完工, t.name AS 流程模板, p."isArchived" AS 已归档, p."createdAt"::date AS 创建日期
  FROM "Project" p LEFT JOIN "ExternalOrg" c ON c.id=p."customerId"
  LEFT JOIN "ProcessTemplate" t ON t.id=p."templateId" ORDER BY p.code)
  TO '/tmp/pm_export/01_projects.csv' WITH CSV HEADER

-- ② 项目成员
\copy (SELECT p.code AS 项目编号, u.name AS 成员, u.username AS 账号,
  CASE m.role WHEN 'OWNER' THEN '负责人' WHEN 'MANAGER' THEN '管理' WHEN 'VIEWER' THEN '只读' ELSE '成员' END AS 项目角色,
  m.title AS 职务
  FROM "ProjectMember" m JOIN "Project" p ON p.id=m."projectId" JOIN "User" u ON u.id=m."userId"
  ORDER BY p.code, m.role)
  TO '/tmp/pm_export/02_members.csv' WITH CSV HEADER

-- ③ 阶段
\copy (SELECT p.code AS 项目编号, ph.code AS 阶段号, ph.name AS 阶段名称, ph."order" AS 顺序,
  CASE ph.status WHEN 'NOT_STARTED' THEN '未开始' WHEN 'IN_PROGRESS' THEN '进行中' WHEN 'DONE' THEN '已完成' WHEN 'SKIPPED' THEN '已跳过' WHEN 'PAUSED' THEN '暂停' END AS 状态,
  ou.name AS 负责人, ph.progress AS 进度,
  ph."plannedStart"::date AS 计划开始, ph."plannedEnd"::date AS 计划结束,
  ph."actualStart"::date AS 实际开始, ph."actualEnd"::date AS 实际完成
  FROM "Phase" ph JOIN "Project" p ON p.id=ph."projectId" LEFT JOIN "User" ou ON ou.id=ph."ownerId"
  ORDER BY p.code, ph."order")
  TO '/tmp/pm_export/03_phases.csv' WITH CSV HEADER

-- ④ 任务
\copy (SELECT p.code AS 项目编号, ph.code AS 阶段号, t.title AS 任务标题,
  CASE t.status WHEN 'TODO' THEN '待办' WHEN 'IN_PROGRESS' THEN '进行中' WHEN 'REVIEW' THEN '待审' WHEN 'DONE' THEN '已完成' WHEN 'CANCELLED' THEN '已取消' END AS 状态,
  CASE t.priority WHEN 'HIGH' THEN '高' WHEN 'URGENT' THEN '紧急' WHEN 'LOW' THEN '低' ELSE '中' END AS 优先级,
  au.name AS 负责人, t."dueDate"::date AS 截止, t."startedAt"::date AS 开始, t."completedAt"::date AS 完成
  FROM "Task" t JOIN "Project" p ON p.id=t."projectId" LEFT JOIN "Phase" ph ON ph.id=t."phaseId"
  LEFT JOIN "User" au ON au.id=t."assigneeId" ORDER BY p.code, ph.code, t.id)
  TO '/tmp/pm_export/04_tasks.csv' WITH CSV HEADER

-- ⑤ 文件交付条目
\copy (SELECT p.code AS 项目编号, fr."phaseCode" AS 阶段号, fr.code AS 文件编号, fr.name AS 文件名称,
  CASE fr.status WHEN 'WAITING' THEN '待提交' WHEN 'SUBMITTED' THEN '已提交' WHEN 'REVIEWING' THEN '审核中' WHEN 'APPROVED' THEN '已批准' WHEN 'REJECTED' THEN '已驳回' WHEN 'NA' THEN '不适用' WHEN 'OBSOLETED' THEN '已作废' END AS 状态,
  ou.name AS 责任人, fr."dueDate"::date AS 截止,
  (SELECT count(*) FROM "File" f WHERE f."requirementId"=fr.id) AS 已传版本数
  FROM "FileRequirement" fr JOIN "Project" p ON p.id=fr."projectId"
  LEFT JOIN "User" ou ON ou.id=fr."ownerId" ORDER BY p.code, fr."phaseCode", fr.code)
  TO '/tmp/pm_export/05_file_requirements.csv' WITH CSV HEADER

-- ⑥ 采购链（订单视角汇总）
\copy (SELECT po.code AS 订单号, p.code AS 项目编号, po.title AS 订单标题,
  CASE po.status WHEN 'DRAFT' THEN '草稿' WHEN 'CONTRACT_PENDING' THEN '待合同' WHEN 'CONFIRMED' THEN '合同已确认' WHEN 'ORDERED' THEN '已下单待付款' WHEN 'PREPARING' THEN '已付款备货中' WHEN 'SHIPPED' THEN '已发货' WHEN 'PARTIAL' THEN '部分到货' WHEN 'COMPLETED' THEN '已完成' WHEN 'CANCELLED' THEN '已取消' END AS 状态,
  s.name AS 供应商, po.amount AS 订单金额, po."paidAmount" AS 已付金额,
  (SELECT count(*) FROM "PurchasePayment" pp WHERE pp."orderId"=po.id) AS 付款笔数,
  (SELECT count(*) FROM "GoodsArrival" ga WHERE ga."orderId"=po.id) AS 到货批次,
  po."orderDate"::date AS 下单日期, po."plannedArrivalDate"::date AS 计划到货
  FROM "PurchaseOrder" po JOIN "Project" p ON p.id=po."projectId"
  LEFT JOIN "ExternalOrg" s ON s.id=po."supplierId" ORDER BY p.code, po.code)
  TO '/tmp/pm_export/06_purchase_orders.csv' WITH CSV HEADER

-- ⑦ 采购申请清单（成员提需求）
\copy (SELECT pr.code AS 清单号, p.code AS 项目编号, u.name AS 提出人,
  CASE pr.status WHEN 'DRAFT' THEN '草稿' WHEN 'SUBMITTED' THEN '已提交' WHEN 'PROCESSING' THEN '采购处理中' WHEN 'DECOMPOSED' THEN '已分解' WHEN 'COMPLETED' THEN '已完成' WHEN 'REJECTED' THEN '已驳回' END AS 状态,
  pr.title AS 名称, (SELECT count(*) FROM "PurchaseRequestItem" i WHERE i."requestId"=pr.id) AS 行数,
  hu.name AS 采购处理人, pr."createdAt"::date AS 创建
  FROM "PurchaseRequest" pr JOIN "Project" p ON p.id=pr."projectId"
  JOIN "User" u ON u.id=pr."requesterId" LEFT JOIN "User" hu ON hu.id=pr."handlerId" ORDER BY pr.code)
  TO '/tmp/pm_export/07_purchase_requests.csv' WITH CSV HEADER

-- ⑧ 报销
\copy (SELECT p.code AS 项目编号, u.name AS 报销人,
  CASE ec.status WHEN 'DRAFT' THEN '草稿' WHEN 'SUBMITTED' THEN '已提交' WHEN 'APPROVED' THEN '已审批' WHEN 'REJECTED' THEN '已驳回' WHEN 'PAID' THEN '已打款' END AS 状态,
  ec."totalAmount" AS 总金额, (SELECT count(*) FROM "ExpenseItem" i WHERE i."claimId"=ec.id) AS 明细数,
  ec.remark AS 备注, ec."createdAt"::date AS 创建
  FROM "ExpenseClaim" ec JOIN "Project" p ON p.id=ec."projectId" JOIN "User" u ON u.id=ec."payeeId"
  ORDER BY p.code, ec."createdAt")
  TO '/tmp/pm_export/08_expense_claims.csv' WITH CSV HEADER

-- ⑨ 状态履历（DataFlow V2 新引擎实证）
\copy (SELECT et."entityType" AS 实体, p.code AS 项目, et."fromValue" AS 从状态, et."toValue" AS 到状态,
  u.name AS 操作人, et.source AS 来源, et.reason AS 原因, et."createdAt" AS 时间
  FROM "EntityTransition" et LEFT JOIN "User" u ON u.id=et."actorId" LEFT JOIN "Project" p ON p.id=et."projectId"
  ORDER BY et."createdAt")
  TO '/tmp/pm_export/09_transitions.csv' WITH CSV HEADER

-- ⑩ 基础字典
\copy (SELECT '部门' AS 类型, name AS 名称, null AS 说明 FROM "Department"
  UNION ALL SELECT '岗位', name, null FROM "JobTitle"
  UNION ALL SELECT '费用分类', name, CASE WHEN "isSystem"=true THEN '系统预置' ELSE '自定义' END FROM "ExpenseCategory"
  UNION ALL SELECT '流程模板', name, '阶段数：' || (SELECT count(*) FROM "TemplateStage" ts WHERE ts."templateId"=t.id) FROM "ProcessTemplate" t
  ORDER BY 1, 2)
  TO '/tmp/pm_export/10_dictionaries.csv' WITH CSV HEADER

-- ⑪ 客户与外部主体
\copy (SELECT name AS 名称, CASE type WHEN 'CUSTOMER' THEN '客户' WHEN 'SUPPLIER' THEN '供应商' WHEN 'OTHER' THEN '其他' END AS 类型,
  (SELECT count(*) FROM "ExternalContact" ec WHERE ec."orgId"="ExternalOrg".id) AS 联系人数, remark AS 备注 FROM "ExternalOrg" ORDER BY type, name)
  TO '/tmp/pm_export/11_external_orgs.csv' WITH CSV HEADER
