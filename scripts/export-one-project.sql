-- 单项目全链数据导出（DEMO25031 → 项目模板样本）
-- 每表输出 JSON 数组（json_agg 单行），供本地组装 Excel + 模板 JSON

\set ON_ERROR_STOP on
\! mkdir -p /tmp/pm_one

\copy (SELECT json_agg(t) FROM (SELECT p.code, p.name, p.status, p.priority, p.amount, c.name AS customer, p.location, p."contractNo", p."signedAt", p."plannedStart", p."plannedEnd", p."actualEnd", p."isArchived" FROM "Project" p LEFT JOIN "ExternalOrg" c ON c.id=p."customerId" WHERE p.code='DEMO25031') t) TO '/tmp/pm_one/00_project.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT u.name AS member, u.username, m.role, m.title FROM "ProjectMember" m JOIN "Project" p ON p.id=m."projectId" JOIN "User" u ON u.id=m."userId" WHERE p.code='DEMO25031' ORDER BY m.role) t) TO '/tmp/pm_one/01_members.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT ph.code, ph.name, ph."order", ph.status, u."jobTitle" AS ownerJobTitle, u.name AS owner, ph.progress, ph."plannedStart", ph."plannedEnd", ph.checklist FROM "Phase" ph JOIN "Project" p ON p.id=ph."projectId" LEFT JOIN "User" u ON u.id=ph."ownerId"  WHERE p.code='DEMO25031' ORDER BY ph."order") t) TO '/tmp/pm_one/02_phases.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT ph.code AS phaseCode, t.title, t.status, t.priority, au.name AS assignee, t."dueDate", t."completedAt", t.revision FROM "Task" t JOIN "Project" p ON p.id=t."projectId" LEFT JOIN "Phase" ph ON ph.id=t."phaseId" LEFT JOIN "User" au ON au.id=t."assigneeId" WHERE p.code='DEMO25031' ORDER BY ph.code, t.id) t) TO '/tmp/pm_one/03_tasks.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT fc."path" AS path, fc.name, fc.kind, (SELECT count(*) FROM "FileRequirement" fr WHERE fr."catalogId"=fc.id) AS itemCount FROM "FileCatalog" fc JOIN "Project" p ON p.id=fc."projectId" WHERE p.code='DEMO25031' ORDER BY fc."path", fc.name) t) TO '/tmp/pm_one/04_catalogs.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT fr."phaseCode", fr.code, fr.name, fr.status, fr.required, u.name AS owner, fr.purpose, fr."dueDate", eo.name AS externalProvider, (SELECT count(*) FROM "File" f WHERE f."requirementId"=fr.id) AS versions FROM "FileRequirement" fr JOIN "Project" p ON p.id=fr."projectId" LEFT JOIN "User" u ON u.id=fr."ownerId" LEFT JOIN "ExternalOrg" eo ON eo.id=fr."externalOrgId" WHERE p.code='DEMO25031' ORDER BY fr."phaseCode", fr.code) t) TO '/tmp/pm_one/05_requirements.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT pr.code AS requestCode, u.name AS requester, pr.status AS requestStatus, pr.title, (SELECT count(*) FROM "PurchaseRequestItem" i WHERE i."requestId"=pr.id) AS items FROM "PurchaseRequest" pr JOIN "Project" p ON p.id=pr."projectId" JOIN "User" u ON u.id=pr."requesterId" WHERE p.code='DEMO25031') t) TO '/tmp/pm_one/06_purchase_requests.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT po.code, po.title, po.status, s.name AS supplier, po.amount, po."paidAmount", po."settlementAmount", (SELECT count(*) FROM "PurchasePayment" pp WHERE pp."orderId"=po.id) AS payments, (SELECT count(*) FROM "GoodsArrival" ga WHERE ga."orderId"=po.id) AS arrivals FROM "PurchaseOrder" po JOIN "Project" p ON p.id=po."projectId" LEFT JOIN "ExternalOrg" s ON s.id=po."supplierId" WHERE p.code='DEMO25031') t) TO '/tmp/pm_one/07_orders.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT ec.status, ec."totalAmount", u.name AS payee, (SELECT json_agg(json_build_object('category', c2.name, 'amount', i.amount, 'date', i."expenseDate", 'desc', i.description)) FROM "ExpenseItem" i LEFT JOIN "ExpenseCategory" c2 ON c2.id=i."categoryId" WHERE i."claimId"=ec.id) AS items FROM "ExpenseClaim" ec JOIN "Project" p ON p.id=ec."projectId" JOIN "User" u ON u.id=ec."payeeId" WHERE p.code='DEMO25031') t) TO '/tmp/pm_one/08_expenses.json' WITH CSV HEADER

\copy (SELECT json_agg(t) FROM (SELECT cv.name, cv.type, (SELECT count(*) FROM "ConversationMember" cm WHERE cm."conversationId"=cv.id) AS memberCount, (SELECT count(*) FROM "Message" m2 WHERE m2."conversationId"=cv.id) AS msgCount FROM "Conversation" cv JOIN "Project" p ON p.id=cv."projectId" WHERE p.code='DEMO25031') t) TO '/tmp/pm_one/09_conversations.json' WITH CSV HEADER

-- ★ 模板视图：阶段×任务×交付物 三层结构（模板 JSON 的直接数据源）
\copy (SELECT json_agg(t) FROM (SELECT ph.code, ph.name, ph."order", u."jobTitle" AS ownerJobTitle, ph.checklist, (SELECT json_agg(json_build_object('title', tk.title, 'priority', tk.priority) ORDER BY tk.id) FROM "Task" tk WHERE tk."phaseId"=ph.id) AS tasks, (SELECT json_agg(json_build_object('name', fr.name, 'code', fr.code, 'required', fr.required, 'purpose', fr.purpose) ORDER BY fr.code) FROM "FileRequirement" fr WHERE fr."projectId"=ph."projectId" AND fr."phaseCode"=ph.code) AS deliverables FROM "Phase" ph JOIN "Project" p ON p.id=ph."projectId" LEFT JOIN "User" u ON u.id=ph."ownerId"  WHERE p.code='DEMO25031' ORDER BY ph."order") t) TO '/tmp/pm_one/10_template_view.json' WITH CSV HEADER
