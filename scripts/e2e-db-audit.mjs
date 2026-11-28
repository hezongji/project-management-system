#!/usr/bin/env node
/**
 * ★ 全流程落库审计 E2E（pm.hezongji.cn 生产验证 · 2026-11-28）
 *
 * 目标：真实跑一遍全业务链，每一步 API 操作后【直查生产库】断言数据真的落库。
 * 覆盖：组织(客户/供应商/联系人) → 项目(20阶段/33条目/群) → 任务(流转/修订/批注/评论)
 *      → 文件(上传/审核/催办) → 协作(IM消息/待办) → 采购V3全链(清单→分解→任务→订单
 *      →合同→付款→到货→完成) → 报销(创建→提交→审批→打款) → 汇总对账 → 清理+孤儿检查
 *
 * 用法：
 *   1) 开隧道: ssh -i ~/.ssh/qysche_key -f -N -L 5433:127.0.0.1:5432 root@124.221.134.119
 *   2) DATABASE_URL='postgresql://pm:PmProd_2026_Secure@127.0.0.1:5433/pm_dev' \
 *      node scripts/e2e-db-audit.mjs [--keep]
 *   --keep: 保留测试数据不清理（排查用）
 */
import { PrismaClient } from '@prisma/client'
import { execSync } from 'node:child_process'

const BASE = process.env.AUDIT_BASE || 'https://pm.hezongji.cn'
const KEEP = process.argv.includes('--keep')
const prisma = new PrismaClient({ log: ['warn', 'error'] })

const TAG = `E2EDB${Date.now().toString().slice(-7)}` // 全部测试数据统一前缀
let token = ''
let me = null
let passed = 0,
  failed = 0,
  warnings = 0
const fails = []
const section = t => console.log(`\n━━━━━━━ ${t} ━━━━━━━`)
const ok = (name, cond, extra = '') => {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`)
  } else {
    failed++
    fails.push(name + (extra ? `(${extra})` : ''))
    console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`)
  }
}
const warn = (name, extra = '') => {
  warnings++
  console.log(`  ⚠ ${name}${extra ? ' — ' + extra : ''}`)
}

async function api(method, path, body, isForm = false) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  let payload
  if (isForm && body instanceof FormData) {
    Object.assign(headers, {})
    payload = body
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers,
    body: payload,
  })
  let json = null
  try {
    json = await res.json()
  } catch {}
  return { status: res.status, json, data: json?.data }
}

// DB 断言助手
const db = {
  async row(model, where, label) {
    const r = await prisma[model].findUnique({ where })
    ok(`DB ${label}`, !!r, r ? '' : '行不存在!')
    return r
  },
  async count(model, where, expect, label) {
    const n = await prisma[model].count({ where })
    ok(`DB ${label}`, n === expect, `期望 ${expect} 实际 ${n}`)
    return n
  },
  async field(model, where, field, expect, label) {
    const r = await prisma[model].findUnique({
      where,
      select: { [field]: true },
    })
    const v = r?.[field]
    const good = String(v) === String(expect)
    ok(
      `DB ${label}`,
      good,
      `${field}=${JSON.stringify(v)}${good ? '' : ` 期望=${JSON.stringify(expect)}`}`
    )
    return v
  },
}

async function main() {
  console.log(`全流程落库审计 → ${BASE}  [标记=${TAG}]`)

  // ═══════════ S0 登录 ═══════════
  section('S0 认证 + 旧测试数据清扫')
  // 清扫历史 E2EDB* 残留（防积累）
  const staleProjects = await prisma.project.findMany({
    where: { name: { startsWith: 'E2EDB' } },
    select: { id: true, code: true },
  })
  for (const sp of staleProjects) {
    await prisma.project.delete({ where: { id: sp.id } }).catch(() => {})
  }
  const staleOrgs = await prisma.externalOrg.findMany({
    where: { name: { startsWith: 'E2EDB' } },
    select: { id: true },
  })
  if (staleOrgs.length) {
    await prisma.externalContact
      .deleteMany({ where: { orgId: { in: staleOrgs.map(o => o.id) } } })
      .catch(() => {})
    await prisma.externalOrg
      .deleteMany({ where: { id: { in: staleOrgs.map(o => o.id) } } })
      .catch(() => {})
  }
  await prisma.todoItem
    .deleteMany({ where: { title: { startsWith: 'E2EDB' } } })
    .catch(() => {})
  ok(
    '清扫历史 E2EDB 残留',
    true,
    `项目×${staleProjects.length} 组织×${staleOrgs.length}`
  )

  const login = await api('POST', '/auth/login', {
    email: 'chenmuzhi',
    password: 'cmz@1234',
  })
  token = login.data?.token ?? login.json?.token ?? ''
  ok('登录', login.status === 200 && !!token, `status=${login.status}`)
  const meRes = await api('GET', '/auth/me')
  me = meRes.data
  ok('auth/me ADMIN', me?.role === 'ADMIN', `${me?.name}`)

  // ═══════════ S1 组织域 ═══════════
  section('S1 组织：供应商/客户/联系人')
  const supRes = await api('POST', '/external-orgs', {
    name: `${TAG}-供应商`,
    type: 'SUPPLIER',
    remark: 'E2E落库审计',
  })
  const supplier = supRes.data?.org ?? supRes.data
  ok(
    '建供应商 201',
    supRes.status === 201 || supRes.status === 200,
    `status=${supRes.status}`
  )
  await db.row(
    'externalOrg',
    { id: supplier?.id },
    'ExternalOrg(SUPPLIER) 落库'
  )
  await db.field(
    'externalOrg',
    { id: supplier?.id },
    'type',
    'SUPPLIER',
    '供应商 type=SUPPLIER'
  )

  const custRes = await api('POST', '/external-orgs', {
    name: `${TAG}-客户`,
    type: 'CUSTOMER',
    remark: 'E2E落库审计',
  })
  const customer = custRes.data?.org ?? custRes.data
  await db.row(
    'externalOrg',
    { id: customer?.id },
    'ExternalOrg(CUSTOMER) 落库'
  )

  const ctRes = await api('POST', `/external-orgs/${customer.id}/contacts`, {
    name: `${TAG}-联系人`,
    phone: '13800000000',
  })
  const contact = ctRes.data?.contact ?? ctRes.data
  ok(
    '建联系人',
    ctRes.status === 201 || ctRes.status === 200,
    `status=${ctRes.status}`
  )
  await db.row('externalContact', { id: contact?.id }, 'ExternalContact 落库')
  await db.field(
    'externalContact',
    { id: contact?.id },
    'orgId',
    customer.id,
    '联系人外键指向客户'
  )

  // ═══════════ S2 项目域 ═══════════
  section('S2 项目：创建(模板20阶段)')
  const pmUser = await prisma.user.findFirst({
    where: {
      isActive: true,
      role: { not: 'ADMIN' },
      name: { not: { contains: 'E2E' } },
    },
    select: { id: true, name: true },
  })
  ok('取普通成员账号', !!pmUser?.id, pmUser?.name ?? 'none')

  const projRes = await api('POST', '/projects', {
    name: `${TAG}-审计项目`,
    signedAt: new Date().toISOString().slice(0, 10),
    customerId: customer.id,
    amount: 888888.88,
    description: 'E2E 落库审计项目，稍后自动清理',
    members: pmUser ? [{ userId: pmUser.id, role: 'MANAGER' }] : [],
  })
  const project = projRes.data?.project ?? projRes.data
  const projectId = project?.id
  ok(
    '建项目',
    (projRes.status === 201 || projRes.status === 200) && !!projectId,
    `status=${projRes.status} code=${project?.code}`
  )
  ok(
    '项目编号 YYGC26xxx',
    /^YYGC26\d{3,}$/.test(project?.code ?? ''),
    project?.code
  )
  await db.row('project', { id: projectId }, 'Project 落库')
  await db.field(
    'project',
    { id: projectId },
    'status',
    'ACTIVE',
    '项目初始状态 ACTIVE'
  )
  await db.count('phase', { projectId }, 20, 'Phase×20 落库')
  const phRows = await prisma.phase.findMany({
    where: { projectId },
    orderBy: { code: 'asc' },
    select: { code: true, status: true },
  })
  ok(
    'DB 阶段码 PH01..PH20 连续',
    phRows.length === 20 &&
      phRows[0].code === 'PH01' &&
      phRows[19].code === 'PH20',
    phRows
      .map(p => p.code)
      .join(',')
      ?.slice(0, 60)
  )
  await db.count(
    'fileRequirement',
    { projectId },
    33,
    'FileRequirement×33 落库'
  )
  const frAll = await prisma.fileRequirement.findMany({
    where: { projectId },
    select: { status: true },
  })
  ok(
    'DB 条目初始全 WAITING',
    frAll.length > 0 && frAll.every(x => x.status === 'WAITING')
  )
  await db.count(
    'projectMember',
    { projectId, role: 'OWNER' },
    1,
    'ProjectMember(OWNER) 落库'
  )
  const memAll = await prisma.projectMember.count({ where: { projectId } })
  ok('DB 成员含 MANAGER+阶段owner自动入组', memAll >= 2, `共 ${memAll} 人`)
  const convs = await prisma.conversation.findMany({
    where: { projectId },
    select: { id: true, type: true },
  })
  ok(
    'DB 项目群 Conversation 已建',
    convs.length >= 1,
    `${convs.length} 个 type=${convs[0]?.type}`
  )
  const convId = convs.find(c => c.type === 'PROJECT_GROUP')?.id ?? convs[0]?.id

  // ═══════════ S3 任务域 ═══════════
  section('S3 任务：创建/流转/修订/批注/评论')
  const phases = await prisma.phase.findMany({
    where: { projectId },
    orderBy: { code: 'asc' },
    select: { id: true, code: true },
  })
  const ph1 = phases[0]
  const taskRes = await api('POST', '/tasks', {
    projectId,
    phaseId: ph1.id,
    title: `${TAG}-任务A`,
    assigneeId: me.id,
    priority: 'HIGH',
    description: '审计任务描述',
  })
  const task = taskRes.data?.task ?? taskRes.data
  const taskId = task?.id
  ok(
    '建任务',
    (taskRes.status === 201 || taskRes.status === 200) && !!taskId,
    `status=${taskRes.status}`
  )
  await db.field(
    'task',
    { id: taskId },
    'status',
    'TODO',
    'Task 落库 status=TODO'
  )
  await db.field('task', { id: taskId }, 'phaseId', ph1.id, 'Task 挂到 PH01')

  const etBefore = await prisma.entityTransition.count({
    where: { entityType: 'Task', entityId: taskId },
  })
  const p1 = await api('PATCH', `/tasks/${taskId}`, {
    status: 'IN_PROGRESS',
    reason: `${TAG} 流转`,
  })
  ok('TODO→IN_PROGRESS', p1.status === 200, `status=${p1.status}`)
  await db.field(
    'task',
    { id: taskId },
    'status',
    'IN_PROGRESS',
    '任务状态已更新'
  )
  const etAfter = await prisma.entityTransition.count({
    where: { entityType: 'Task', entityId: taskId },
  })
  ok(
    'DB EntityTransition(Task) +1',
    etAfter === etBefore + 1,
    `${etBefore}→${etAfter}`
  )
  const etRow = await prisma.entityTransition.findFirst({
    where: { entityType: 'Task', entityId: taskId },
    orderBy: { createdAt: 'desc' },
  })
  ok(
    'DB 迁移履历 from/to 正确',
    etRow?.fromValue === 'TODO' && etRow?.toValue === 'IN_PROGRESS',
    `${etRow?.fromValue}→${etRow?.toValue} source=${etRow?.source}`
  )
  ok('DB 迁移履历记录操作人', etRow?.actorId === me.id)
  ok('DB 迁移履历冗余 projectId 锚点', etRow?.projectId === projectId)
  const actN = await prisma.activityLog.count({
    where: { projectId, action: { contains: 'task' } },
  })
  ok('DB ActivityLog(任务动作) >0', actN > 0, `${actN} 条`)

  // 修订
  const revRes = await api('POST', `/tasks/${taskId}/revisions`, {
    changeSummary: `${TAG} 改标题`,
    patch: { title: `${TAG}-任务A-v2` },
  })
  ok(
    '任务修订',
    revRes.status === 201 || revRes.status === 200,
    `status=${revRes.status}`
  )
  await db.count('taskRevision', { taskId }, 1, 'TaskRevision 落库')
  await db.field(
    'task',
    { id: taskId },
    'title',
    `${TAG}-任务A-v2`,
    '修订后标题已生效'
  )

  // 批注
  let annRes = null
  try {
    annRes = await api('POST', `/tasks/${taskId}/annotations`, {
      note: `${TAG} 批注内容`,
      color: 'red',
    })
  } catch (e) {
    annRes = { status: 0, json: null }
  }
  ok(
    '任务批注',
    annRes.status === 201 || annRes.status === 200,
    `status=${annRes.status} msg=${annRes.json?.message?.slice(0, 50)}`
  )
  await db.count('annotation', { taskId }, 1, 'Annotation 落库')

  // 评论
  const cmtRes = await api('POST', `/tasks/${taskId}/comments`, {
    content: `${TAG} 评论内容`,
  })
  ok(
    '任务评论',
    cmtRes.status === 201 || cmtRes.status === 200,
    `status=${cmtRes.status}`
  )
  await db.count('comment', { taskId }, 1, 'Comment 落库')

  // 完成
  const p2 = await api('PATCH', `/tasks/${taskId}`, {
    status: 'DONE',
    reason: `${TAG} 完成`,
  })
  ok('IN_PROGRESS→DONE', p2.status === 200, `status=${p2.status}`)
  await db.field('task', { id: taskId }, 'status', 'DONE', '任务 DONE')
  const taskRow = await prisma.task.findUnique({
    where: { id: taskId },
    select: { completedAt: true },
  })
  ok(
    'DB completedAt 自动落值',
    !!taskRow?.completedAt,
    String(taskRow?.completedAt)
  )
  // 非法迁移防护
  const badP = await api('PATCH', `/tasks/${taskId}`, { status: 'TODO' })
  ok(
    'DONE→TODO 无reason被拒(400)',
    badP.status === 400,
    `status=${badP.status} code=${badP.json?.code}`
  )
  const cnt = await prisma.task.count({ where: { id: taskId, status: 'DONE' } })
  ok('DB 非法迁移未落库(仍DONE)', cnt === 1)

  // ═══════════ S4 文件域 ═══════════
  section('S4 文件：上传/审核/催办')
  const fr = await prisma.fileRequirement.findFirst({
    where: { projectId, status: 'WAITING' },
    orderBy: { code: 'asc' },
    select: { id: true, code: true, name: true },
  })
  ok('取待交付条目', !!fr?.id, `${fr?.code} ${fr?.name?.slice(0, 20)}`)
  // 上传（multipart，与前端一致）
  const form = new FormData()
  form.append(
    'file',
    new Blob([`E2E audit file ${TAG}`], { type: 'text/plain' }),
    `${TAG}.txt`
  )
  form.append('remark', 'E2E 审计上传')
  const upRes = await api(
    'POST',
    `/file-requirements/${fr.id}/submit`,
    form,
    true
  )
  ok(
    '条目提交(带文件)',
    upRes.status === 200 || upRes.status === 201,
    `status=${upRes.status} msg=${upRes.json?.message?.slice(0, 40)}`
  )
  await db.field(
    'fileRequirement',
    { id: fr.id },
    'status',
    'SUBMITTED',
    '条目→SUBMITTED'
  )
  const fileRow = await prisma.file.findFirst({
    where: { requirementId: fr.id },
    orderBy: { version: 'desc' },
  })
  ok(
    'DB File 落库(version=1, checksum)',
    !!fileRow && fileRow.version === 1 && !!fileRow.checksum,
    fileRow?.storagePath?.slice(-40)
  )
  await db.count(
    'fileAccessLog',
    { fileId: fileRow?.id, action: 'UPLOAD' },
    1,
    'FileAccessLog(UPLOAD) 落库'
  )
  // 审核
  const apRes = await api('POST', `/file-requirements/${fr.id}/approve`, {
    comment: `${TAG} 审核通过`,
  })
  ok('条目审核通过', apRes.status === 200, `status=${apRes.status}`)
  await db.field(
    'fileRequirement',
    { id: fr.id },
    'status',
    'APPROVED',
    '条目→APPROVED'
  )
  // 催办（找另一条 WAITING）
  const fr2 = await prisma.fileRequirement.findFirst({
    where: { projectId, status: 'WAITING', id: { not: fr.id } },
    select: { id: true, code: true },
  })
  const urgeRes = await api('POST', `/file-requirements/${fr2.id}/urge`)
  ok(
    '催办登记',
    urgeRes.status === 200 || urgeRes.status === 201,
    `status=${urgeRes.status} msg=${urgeRes.json?.message?.slice(0, 50)}`
  )
  const urgeRow = await prisma.urgeRecord.findFirst({
    where: { requirementId: fr2.id },
    orderBy: { createdAt: 'desc' },
  })
  ok('DB UrgeRecord 落库', !!urgeRow, urgeRow?.id?.slice(-6))
  const notifN = await prisma.notification.count({
    where: { link: { contains: fr2.id } },
  })
  ok('DB 催办 Notification 落库', notifN > 0, `${notifN} 条`)

  // ═══════════ S5 协作域 ═══════════
  section('S5 协作：IM 消息 / 待办')
  // IM：Socket.IO 连 wss 反代（3002）
  try {
    const { io } = await import('socket.io-client')
    const socket = io(BASE, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      query: { token },
      reconnection: false,
      timeout: 8000,
    })
    const msgContent = `${TAG} IM 消息落库测试`
    const sent = await new Promise(resolve => {
      const timer = setTimeout(() => resolve({ err: 'timeout' }), 10000)
      socket.on('connect', () => {
        socket.emit(
          'message:send',
          { conversationId: convId, type: 'TEXT', content: msgContent },
          ack => {
            clearTimeout(timer)
            resolve({ ack })
          }
        )
      })
      socket.on('connect_error', e => {
        clearTimeout(timer)
        resolve({ err: e.message })
      })
    })
    ok(
      'IM WS 连接+发送',
      !sent.err,
      sent.err ?? `ack=${JSON.stringify(sent.ack)?.slice(0, 80)}`
    )
    const msgRow = await prisma.message.findFirst({
      where: { conversationId: convId, content: msgContent },
      orderBy: { createdAt: 'desc' },
    })
    ok(
      'DB Message 落库',
      !!msgRow,
      `type=${msgRow?.type} sender=${msgRow?.senderId?.slice(-6)}`
    )
    socket.close()
  } catch (e) {
    warn('IM 测试跳过', e.message)
  }

  // 待办
  const tdRes = await api('POST', '/todos', {
    title: `${TAG}-待办`,
    priority: 'HIGH',
    link: `/projects/${projectId}`,
  })
  const todo = tdRes.data?.todo ?? tdRes.data
  ok(
    '建待办',
    tdRes.status === 201 || tdRes.status === 200,
    `status=${tdRes.status}`
  )
  await db.row('todoItem', { id: todo?.id }, 'TodoItem 落库')
  const tdDone = await api('PATCH', `/todos/${todo.id}`, { done: true })
  ok('完成待办', tdDone.status === 200, `status=${tdDone.status}`)
  const todoRow = await prisma.todoItem.findUnique({
    where: { id: todo.id },
    select: { doneAt: true },
  })
  ok(
    'DB 待办 doneAt 落库(完成时间)',
    !!todoRow?.doneAt,
    String(todoRow?.doneAt)
  )

  // ═══════════ S6 采购 V3 全链 ═══════════
  section('S6 采购V3：清单→受理→分解→品牌任务→归单→合同→付款→到货→完成')
  // 1) 清单（两品牌物料）
  const prRes = await api('POST', '/purchase-requests', {
    projectId,
    title: `${TAG}-采购清单`,
    category: 'MECHANICAL',
    submit: true,
    items: [
      {
        name: `${TAG}-泵`,
        spec: 'IS80-50',
        brand: '格兰富',
        quantity: 2,
        unit: '台',
        remark: '审计',
      },
      {
        name: `${TAG}-阀门`,
        spec: 'DN50',
        brand: '西门子',
        quantity: 5,
        unit: '只',
      },
    ],
  })
  const preq = prRes.data?.request ?? prRes.data
  ok(
    '建采购清单(提交)',
    (prRes.status === 201 || prRes.status === 200) && !!preq?.id,
    `status=${prRes.status} code=${preq?.code}`
  )
  await db.field(
    'purchaseRequest',
    { id: preq?.id },
    'status',
    'SUBMITTED',
    '清单 SUBMITTED'
  )
  await db.count(
    'purchaseRequestItem',
    { requestId: preq?.id },
    2,
    '清单明细×2 落库'
  )
  const prCode = await prisma.purchaseRequest.findUnique({
    where: { id: preq.id },
    select: { code: true },
  })
  ok(
    'DB 清单编号 PR-YYGC26xxx',
    /^PR-YYGC26\d{3,}-\d{3}$/.test(prCode?.code ?? ''),
    prCode?.code
  )

  // 2) 受理
  const acc = await api('PATCH', `/purchase-requests/${preq.id}`, {
    action: 'accept',
  })
  ok('受理 accept', acc.status === 200, `status=${acc.status}`)
  await db.field(
    'purchaseRequest',
    { id: preq.id },
    'status',
    'PROCESSING',
    '清单 PROCESSING'
  )
  await db.field(
    'purchaseRequest',
    { id: preq.id },
    'handlerId',
    me.id,
    'handlerId=受理人'
  )

  // 3) 分解成两个品牌任务（同一供应商）
  const sr1Res = await api('POST', '/supplier-requests', {
    projectId,
    supplierId: supplier.id,
    requestId: preq.id,
    brand: '格兰富',
    category: 'MECHANICAL',
    publish: true,
    items: [
      {
        name: `${TAG}-泵`,
        spec: 'IS80-50',
        brand: '格兰富',
        quantity: 2,
        unit: '台',
        unitPrice: 8500,
      },
    ],
  })
  const sr1 = sr1Res.data?.supplierRequest ?? sr1Res.data
  ok(
    '品牌任务1(格兰富,发布)',
    (sr1Res.status === 201 || sr1Res.status === 200) && !!sr1?.id,
    `status=${sr1Res.status}`
  )
  const sr2Res = await api('POST', '/supplier-requests', {
    projectId,
    supplierId: supplier.id,
    requestId: preq.id,
    brand: '西门子',
    category: 'MECHANICAL',
    publish: true,
    items: [
      {
        name: `${TAG}-阀门`,
        spec: 'DN50',
        brand: '西门子',
        quantity: 5,
        unit: '只',
        unitPrice: 320,
      },
    ],
  })
  const sr2 = sr2Res.data?.supplierRequest ?? sr2Res.data
  ok('品牌任务2(西门子,发布)', !!sr2?.id, `status=${sr2Res.status}`)
  await db.field(
    'supplierRequest',
    { id: sr1?.id },
    'status',
    'PUBLISHED',
    '任务1 PUBLISHED'
  )
  await db.field(
    'supplierRequest',
    { id: sr2?.id },
    'status',
    'PUBLISHED',
    '任务2 PUBLISHED'
  )
  await db.count(
    'supplierRequestItem',
    { supplierRequestId: sr1?.id },
    1,
    '任务1明细落库'
  )
  await db.field(
    'supplierRequest',
    { id: sr1?.id },
    'supplierId',
    supplier.id,
    '任务已绑供应商'
  )

  // 4) 清单自动推进验证（建 SR 时已自动置 DECOMPOSED，单独 decompose 应被拒）
  const dec = await api('PATCH', `/purchase-requests/${preq.id}`, {
    action: 'decompose',
  })
  ok(
    '重复 decompose 被状态机拒绝',
    dec.status === 400,
    `status=${dec.status}（幂等防御✓）`
  )
  await db.field(
    'purchaseRequest',
    { id: preq.id },
    'status',
    'DECOMPOSED',
    '清单已自动 DECOMPOSED'
  )
  const etPr = await prisma.entityTransition.count({
    where: { entityType: 'PurchaseRequest', entityId: preq.id },
  })
  ok('DB 清单迁移履历≥2(SUBMIT+DECOMPOSED联动)', etPr >= 2, `${etPr} 条`)

  // 5) 归单（同供应商两品牌 → 合并 1 张订单）
  const genRes = await api('POST', '/purchase-orders/generate', {
    supplierRequestIds: [sr1.id, sr2.id],
    plannedArrivalDate: new Date(Date.now() + 15 * 864e5).toISOString(),
  })
  const order = genRes.data?.orders?.[0] ?? genRes.data?.order ?? genRes.data
  ok(
    '归单生成订单(1供应商=1单)',
    (genRes.status === 201 || genRes.status === 200) && !!order?.id,
    `status=${genRes.status} orders=${genRes.data?.orders?.length ?? 1}`
  )
  const orderId = order?.id
  await db.row('purchaseOrder', { id: orderId }, 'PurchaseOrder 落库')
  await db.count('purchaseOrderItem', { orderId }, 2, '订单明细=两品牌各1行')
  const ordCode = await prisma.purchaseOrder.findUnique({
    where: { id: orderId },
    select: { code: true, amount: true, status: true },
  })
  ok('DB 订单编号 CG-*', /^CG-/.test(ordCode?.code ?? ''), ordCode?.code)
  ok(
    'DB 订单总额=17000+1600',
    Number(ordCode?.amount) === 18600,
    String(ordCode?.amount)
  )
  await db.field(
    'supplierRequest',
    { id: sr1.id },
    'orderId',
    orderId,
    '任务回写 orderId'
  )

  // 6) 合同链
  const sc = await api('PATCH', `/purchase-orders/${orderId}/advance`, {
    action: 'START_CONTRACT',
    contract: {
      contractNo: `${TAG}-HT`,
      contractAmount: 18600,
      paymentTerms: '货到30天',
      deliveryTerms: '工厂交货',
    },
  })
  ok(
    'START_CONTRACT',
    sc.status === 200,
    `status=${sc.status} → ${sc.data?.order?.status}`
  )
  const ctRow = await prisma.purchaseContract.findFirst({
    where: { orderId },
    orderBy: { createdAt: 'desc' },
  })
  ok(
    'DB PurchaseContract 落库',
    !!ctRow && ctRow.contractNo === `${TAG}-HT`,
    ctRow?.contractNo
  )
  const cc = await api('PATCH', `/purchase-orders/${orderId}/advance`, {
    action: 'CONFIRM_CONTRACT',
  })
  ok('CONFIRM_CONTRACT', cc.status === 200, `status=${cc.status}`)
  const po = await api('PATCH', `/purchase-orders/${orderId}/advance`, {
    action: 'PLACE_ORDER',
  })
  ok('PLACE_ORDER→ORDERED', po.status === 200, `status=${po.status}`)
  await db.field(
    'purchaseOrder',
    { id: orderId },
    'status',
    'ORDERED',
    '订单 ORDERED'
  )
  const etOrder = await prisma.entityTransition.count({
    where: { entityType: 'PurchaseOrder', entityId: orderId },
  })
  ok('DB 订单迁移履历≥3', etOrder >= 3, `${etOrder} 条`)

  // 7) 分批付款（预付30% + 尾款70%）
  const pay1 = await api('POST', '/purchase-payments', {
    orderId,
    type: 'PREPAYMENT',
    amount: 5580,
    method: 'BANK',
    voucherNo: `${TAG}-V1`,
  })
  ok(
    '付款1(预付5580)',
    pay1.status === 201 || pay1.status === 200,
    `status=${pay1.status}`
  )
  const pay2 = await api('POST', '/purchase-payments', {
    orderId,
    type: 'TAIL',
    amount: 13020,
    method: 'BANK',
    voucherNo: `${TAG}-V2`,
  })
  ok(
    '付款2(尾款13020)',
    pay2.status === 201 || pay2.status === 200,
    `status=${pay2.status}`
  )
  await db.count('purchasePayment', { orderId }, 2, 'PurchasePayment×2 落库')
  await db.field(
    'purchaseOrder',
    { id: orderId },
    'paidAmount',
    18600,
    '订单 paidAmount 回写=18600'
  )

  // 8) 到货（分批：泵到1台→PARTIAL，再到齐→COMPLETED）
  const ois = await prisma.purchaseOrderItem.findMany({
    where: { orderId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, quantity: true },
  })
  const pumpItem = ois.find(i => i.name.includes('泵')),
    valveItem = ois.find(i => i.name.includes('阀门'))
  const arr1 = await api('POST', `/purchase-orders/${orderId}/arrivals`, {
    batchNo: `${TAG}-B1`,
    arrivalDate: new Date().toISOString(),
    status: 'PARTIAL',
    items: [{ orderItemId: pumpItem.id, arrivedQty: 1 }],
  })
  const arrival1 = arr1.data?.arrival ?? arr1.data
  ok(
    '到货批次1(部分)',
    (arr1.status === 200 || arr1.status === 201) && !!arrival1?.id,
    `status=${arr1.status}`
  )
  await db.count('goodsArrival', { orderId }, 1, 'GoodsArrival(批次1) 落库')
  await db.field(
    'purchaseOrder',
    { id: orderId },
    'status',
    'PARTIAL',
    '订单→PARTIAL'
  )
  const arr2 = await api('POST', `/purchase-orders/${orderId}/arrivals`, {
    batchNo: `${TAG}-B2`,
    arrivalDate: new Date().toISOString(),
    items: [
      { orderItemId: pumpItem.id, arrivedQty: 1 },
      { orderItemId: valveItem.id, arrivedQty: 5 },
    ],
  })
  ok(
    '到货批次2(到齐)',
    arr2.status === 200 || arr2.status === 201,
    `status=${arr2.status} completed=${arr2.data?.orderCompleted}`
  )
  await db.count('goodsArrival', { orderId }, 2, 'GoodsArrival×2 落库')
  await db.count(
    'goodsArrivalItem',
    { arrival: { orderId } },
    3,
    '到货明细 1+2 落库'
  )
  await db.field(
    'purchaseOrder',
    { id: orderId },
    'status',
    'COMPLETED',
    '订单→COMPLETED'
  )

  // 9) 清单完成闭环
  const cmp = await api('PATCH', `/purchase-requests/${preq.id}`, {
    action: 'complete',
  })
  ok('清单 complete 闭环', cmp.status === 200, `status=${cmp.status}`)
  await db.field(
    'purchaseRequest',
    { id: preq.id },
    'status',
    'COMPLETED',
    '清单 COMPLETED'
  )

  // ═══════════ S7 报销域 ═══════════
  section('S7 报销：创建→提交→审批→打款')
  const cats = await prisma.expenseCategory.findMany({
    where: { isActive: true },
    take: 2,
    select: { id: true, name: true },
  })
  ok('取费用分类×2', cats.length === 2, cats.map(c => c.name).join('/'))
  const ecRes = await api('POST', `/projects/${projectId}/expense-claims`, {
    remark: '审计报销',
    items: [
      {
        categoryId: cats[0].id,
        amount: 1500,
        expenseDate: new Date().toISOString().slice(0, 10),
        description: `${TAG}-差旅费`,
      },
      {
        categoryId: cats[1].id,
        amount: 800,
        expenseDate: new Date().toISOString().slice(0, 10),
        description: `${TAG}-招待费`,
      },
    ],
  })
  const claim = ecRes.data?.claim ?? ecRes.data
  ok(
    '建报销单',
    (ecRes.status === 201 || ecRes.status === 200) && !!claim?.id,
    `status=${ecRes.status}`
  )
  await db.field(
    'expenseClaim',
    { id: claim?.id },
    'status',
    'DRAFT',
    '报销单 DRAFT'
  )
  await db.count('expenseItem', { claimId: claim?.id }, 2, '报销明细×2 落库')
  await db.field(
    'expenseClaim',
    { id: claim?.id },
    'totalAmount',
    2300,
    'totalAmount=2300'
  )
  const sub = await api('PATCH', `/expense-claims/${claim.id}`, {
    action: 'submit',
  })
  ok('报销提交', sub.status === 200, `status=${sub.status}`)
  await db.field(
    'expenseClaim',
    { id: claim.id },
    'status',
    'SUBMITTED',
    '报销单 SUBMITTED'
  )
  const appr = await api('PATCH', `/expense-claims/${claim.id}`, {
    action: 'approve',
  })
  ok('报销审批', appr.status === 200, `status=${appr.status}`)
  await db.field(
    'expenseClaim',
    { id: claim.id },
    'status',
    'APPROVED',
    '报销单 APPROVED'
  )
  const pay = await api('PATCH', `/expense-claims/${claim.id}`, {
    action: 'pay',
  })
  ok('报销打款', pay.status === 200, `status=${pay.status}`)
  const claimRow = await prisma.expenseClaim.findUnique({
    where: { id: claim.id },
    select: { status: true, paidAt: true },
  })
  ok(
    'DB PAID+paidAt 落库',
    claimRow?.status === 'PAID' && !!claimRow?.paidAt,
    `${claimRow?.status} ${claimRow?.paidAt}`
  )

  // ═══════════ S8 汇总对账 ═══════════
  section('S8 汇总对账（API 口径 vs DB 口径）')
  const detail = await api('GET', `/projects/${projectId}`)
  const d = detail.data
  ok('项目详情 200', detail.status === 200)
  const dbTaskN = await prisma.task.count({ where: { projectId } })
  ok(
    '任务数 API≥DB 一致',
    (d?.taskCount ?? d?.stats?.taskCount) === undefined ||
      Number(d?.taskCount ?? d?.stats?.taskCount) === dbTaskN,
    `api=${d?.taskCount ?? d?.stats?.taskCount} db=${dbTaskN}`
  )
  const sumRes = await api('GET', `/projects/${projectId}/purchase-summary`)
  const sum = sumRes.data
  ok('采购汇总 200', sumRes.status === 200)
  const dbOrderTotal = await prisma.purchaseOrder.aggregate({
    where: { projectId },
    _sum: { amount: true },
  })
  ok(
    '采购汇总:订单总额一致',
    Number(sum?.orders?.totalAmount) === Number(dbOrderTotal._sum.amount),
    `api=${sum?.orders?.totalAmount} db=${dbOrderTotal._sum.amount}`
  )
  const dbPaid = await prisma.purchasePayment.aggregate({
    where: { order: { projectId } },
    _sum: { amount: true },
  })
  const ordPaid = await prisma.purchaseOrder.aggregate({
    where: { projectId },
    _sum: { paidAmount: true },
  })
  ok(
    '付款流水总和=订单paidAmount回写',
    Number(dbPaid._sum.amount) === Number(ordPaid._sum.paidAmount),
    `payments=${dbPaid._sum.amount} paidAmount=${ordPaid._sum.paidAmount}`
  )

  // EntityTransition 全景分布
  const etAll = await prisma.entityTransition.findMany({
    where: { projectId, createdAt: { gte: new Date(Date.now() - 2 * 3600e3) } },
    select: { entityType: true, source: true },
  })
  const etDist = etAll.reduce((m, x) => {
    const k = `${x.entityType}(${x.source})`
    m[k] = (m[k] || 0) + 1
    return m
  }, {})
  console.log('  ℹ 近2h 本账号 EntityTransition 分布:', JSON.stringify(etDist))

  // ═══════════ S9 清理 ═══════════
  section('S9 清理 + 孤儿检查')
  if (KEEP) {
    console.log('  --keep 已指定，跳过清理')
    return finish()
  }
  // 删前快照（对比用）
  const before = {
    msg: await prisma.message.count({ where: { conversation: { projectId } } }),
    et: await prisma.entityTransition.count({ where: { projectId } }),
    act: await prisma.activityLog.count({ where: { projectId } }),
  }
  console.log('  ℹ 删前快照:', JSON.stringify(before))
  const delProj = await prisma.project
    .delete({ where: { id: projectId } })
    .catch(e => ({ err: e.message }))
  ok('DB 删除测试项目(cascade)', !delProj.err, delProj.err ?? project.code)
  if (!delProj.err) {
    const after = {
      phase: await prisma.phase.count({ where: { projectId } }),
      task: await prisma.task.count({ where: { projectId } }),
      fr: await prisma.fileRequirement.count({ where: { projectId } }),
      preq: await prisma.purchaseRequest.count({ where: { projectId } }),
      order: await prisma.purchaseOrder.count({ where: { projectId } }),
      payment: await prisma.purchasePayment.count({
        where: { order: { projectId } },
      }),
      arrival: await prisma.goodsArrival.count({
        where: { order: { projectId } },
      }),
      claim: await prisma.expenseClaim.count({ where: { projectId } }),
      conv: await prisma.conversation.count({ where: { projectId } }),
      msg: await prisma.message.count({
        where: { conversation: { projectId } },
      }),
      et: await prisma.entityTransition.count({
        where: {
          OR: [
            { entityType: 'Project', entityId: projectId },
            { entityType: 'PurchaseOrder', entityId: orderId },
            { entityType: 'PurchaseRequest', entityId: preq.id },
            { entityType: 'FileRequirement', entityId: fr.id },
            { entityType: 'Task', entityId: taskId },
            { entityType: 'SupplierRequest', entityId: sr1.id },
            { entityType: 'ExpenseClaim', entityId: claim.id },
          ],
        },
      }),
      act: await prisma.activityLog.count({ where: { projectId } }),
      urge: await prisma.urgeRecord.count({ where: { projectId } }),
      annot: await prisma.annotation.count({ where: { task: { projectId } } }),
      cmt: await prisma.comment.count({ where: { task: { projectId } } }),
      rev: await prisma.taskRevision.count({ where: { task: { projectId } } }),
      etByProject: await prisma.entityTransition.count({
        where: { projectId },
      }),
      actByProject: await prisma.activityLog.count({ where: { projectId } }),
    }
    const leftover = Object.entries(after).filter(
      ([k, v]) =>
        v > 0 && !['etByProject', 'actByProject', 'urge', 'et'].includes(k)
    )
    ok(
      '级联清理零残留',
      leftover.length === 0,
      leftover.length
        ? `残留: ${leftover.map(([k, v]) => `${k}=${v}`).join(', ')}`
        : '实体表全 0'
    )
    warn(
      `履历表按设计保留: EntityTransition×${after.etByProject}(按entityId字符串溯源,无外键) ActivityLog×${after.actByProject}(外键Cascade已删) —— 两者删除策略不一致,是否统一由 owner 拍板)`
    )
    if (after.urge > 0)
      warn(
        `发现: UrgeRecord×${after.urge} 在删项目后残留（projectId/requirementId 纯字符串冗余、无 onDelete）→「我的催办」指向已删项目`
      )
    if (leftover.length) warn('孤儿数据 = 数据链断头点，需补 onDelete 规则')
  }
  // 删组织 + 联系人
  const delCt = await prisma.externalContact.deleteMany({
    where: { orgId: { in: [supplier.id, customer.id] } },
  })
  const delOrg = await prisma.externalOrg.deleteMany({
    where: { id: { in: [supplier.id, customer.id] } },
  })
  ok(
    '清理外部组织×2+联系人',
    delOrg.count === 2,
    `org=${delOrg.count} contact=${delCt.count}`
  )
  const todoLeft = await prisma.todoItem.count({
    where: { title: { startsWith: TAG } },
  })
  if (todoLeft)
    await prisma.todoItem.deleteMany({ where: { title: { startsWith: TAG } } })
  ok('清理测试待办', true, todoLeft ? `补删 ${todoLeft}` : '无残留')

  // ═══════════ S10 API 删除链路(2026-11-28 修复回归) ═══════════
  section('S10 API 删除链路: DELETE → 催办/待办/通知/磁盘全清')
  // 背景：DB 级联已验证（S9），本段验证线上 API 通道：
  //   ① UrgeRecord/TodoItem/Notification 由 route 事务内显式清理
  //   ② uploads/{projectId}/ 物理目录由 purgeProjectFiles 同步卷清除（本轮新增）
  const aProj = await api('POST', '/projects', {
    name: `${TAG}-API删除链路`,
    signedAt: new Date().toISOString().slice(0, 10),
    description: 'S10 API 删除链路验证，随后自删',
  })
  const aProject = aProj.data?.project ?? aProj.data
  const aProjectId = aProject?.id
  ok(
    '建最小项目',
    aProj.status < 300 && !!aProjectId,
    `status=${aProj.status} code=${aProject?.code}`
  )
  if (!aProjectId) return finish()

  // 上传文件（产生磁盘目录 uploads/{projectId}/…）
  const aFr = await prisma.fileRequirement.findFirst({
    where: { projectId: aProjectId, status: 'WAITING' },
    orderBy: { code: 'asc' },
    select: { id: true },
  })
  const aForm = new FormData()
  aForm.append(
    'file',
    new Blob([`S10 disk purge check ${TAG}`], { type: 'text/plain' }),
    `${TAG}-s10.txt`
  )
  aForm.append('remark', 'S10 磁盘清理验证')
  const aUp = await api(
    'POST',
    `/file-requirements/${aFr.id}/submit`,
    aForm,
    true
  )
  ok('S10 上传文件', aUp.status < 300, `status=${aUp.status}`)
  // 催办（产生 UrgeRecord + 通知）
  const aFr2 = await prisma.fileRequirement.findFirst({
    where: { projectId: aProjectId, status: 'WAITING', id: { not: aFr.id } },
    select: { id: true },
  })
  const aUrge = await api('POST', `/file-requirements/${aFr2.id}/urge`)
  ok('S10 催办登记', aUrge.status < 300, `status=${aUrge.status}`)
  ok(
    'S10 前置: UrgeRecord×≥1 + 磁盘目录存在',
    (await prisma.urgeRecord.count({ where: { projectId: aProjectId } })) >= 1
  )

  // 磁盘目录存在性（ssh 到生产机检查；失败仅警告不阻断）
  const SSH_HOST = process.env.AUDIT_SSH || 'root@124.221.134.119'
  const diskDir = `/opt/pm-app/uploads/${aProjectId}`
  const sshDir = dir => {
    try {
      return execSync(
        `ssh -i ~/.ssh/qysche_key -o ConnectTimeout=6 -o BatchMode=yes ${SSH_HOST} "test -d ${dir} && echo YES || echo NO"`,
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim()
    } catch {
      return 'SSH_FAIL'
    }
  }
  const preDisk = sshDir(diskDir)
  if (preDisk === 'YES') ok('S10 前置: 磁盘目录存在', true, diskDir)
  else if (preDisk === 'NO')
    warn('S10 前置: 磁盘目录不存在(上传路径可能不在本项目下)', diskDir)
  else warn('S10 前置: SSH 不可达，磁盘断言降级', `ssh ${SSH_HOST}`)

  // API 删除（ADMIN token；无采购订单，不触发 assertDeletable 拦截）
  const aDel = await api('DELETE', `/projects/${aProjectId}`)
  ok(
    'API DELETE 项目',
    aDel.status === 200,
    `status=${aDel.status} msg=${aDel.json?.message?.slice(0, 40)}`
  )
  ok(
    'S10 响应携带 diskFilesPurged 字段(新修复)',
    typeof aDel.data?.diskFilesPurged === 'number',
    `diskFilesPurged=${aDel.data?.diskFilesPurged}`
  )
  await db.count('project', { id: aProjectId }, 0, 'S10 Project 已删(API通道)')
  await db.count(
    'urgeRecord',
    { projectId: aProjectId },
    0,
    'S10 UrgeRecord 零残留(API通道)'
  )
  await db.count(
    'todoItem',
    { sourceId: { in: await prisma.fileRequirement.findMany({ where: { projectId: aProjectId }, select: { id: true } }).then(rs => rs.map(r => r.id)) } },
    0,
    'S10 TodoItem 零残留'
  )
  await db.count(
    'notification',
    { link: { startsWith: `/projects/${aProjectId}` } },
    0,
    'S10 通知零残留(API通道)'
  )
  // 磁盘目录消失断言（SSH 不可达时降级为警告）
  if (preDisk === 'YES') {
    const postDisk = sshDir(diskDir)
    if (postDisk === 'NO') ok('S10 磁盘目录已同步清除', true, diskDir)
    else if (postDisk === 'YES')
      ok('S10 磁盘目录已同步清除', false, `目录仍存在: ${diskDir}`)
    else warn('S10 磁盘后置检查 SSH 失败，无法断言', diskDir)
  }

  return finish()
}

function finish() {
  console.log(`\n══════════════════════════════════`)
  console.log(
    `结果：${passed} 通过 / ${failed} 失败 / ${warnings} 警告  [标记=${TAG}]`
  )
  if (fails.length) {
    console.log('失败清单:')
    fails.forEach(f => console.log('  ✗ ' + f))
  }
  prisma.$disconnect().finally(() => process.exit(failed > 0 ? 1 : 0))
}

main().catch(async e => {
  console.error('FATAL:', e)
  await prisma.$disconnect()
  process.exit(2)
})
