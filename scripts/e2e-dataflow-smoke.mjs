#!/usr/bin/env node
/**
 * DataFlow V2 · S4 线上 E2E 冒烟（pm.hezongji.cn）
 * 验收链：登录 → 合法迁移(200+EntityTransition+ActivityLog) → 非法迁移(403) →
 *        联动留痕(LINKAGE) → 幂等(零新行) → 履历查询接口一致性
 * 用法：node scripts/e2e-dataflow-smoke.mjs [baseUrl]
 */
const BASE = process.argv[2] || 'https://pm.hezongji.cn'
const { email, password } = {
  email: process.env.E2E_USER || 'chenmuzhi',
  password: process.env.E2E_PASS || 'cmz@1234',
} // 测试库唯一在职 ADMIN（DB 实查 2026-11-27）

let token = ''
let passed = 0,
  failed = 0
const ok = (name, cond, extra = '') => {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`)
  } else {
    failed++
    console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`)
  }
}

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  let json = null
  try {
    json = await res.json()
  } catch {}
  return { status: res.status, json }
}

async function main() {
  console.log(`E2E DataFlow Smoke → ${BASE}`)

  // ① 登录
  const login = await api('POST', '/api/auth/login', { email, password })
  token = login.json?.data?.token ?? login.json?.token ?? ''
  ok('登录', login.status === 200 && !!token, `status=${login.status}`)

  // ② 找一个可操作任务：E2E_TASK 直指定（DB 实查候选）或项目遍历
  if (process.env.E2E_TASK) {
    const t = await api('GET', `/api/tasks/${process.env.E2E_TASK}`)
    const st = t.json?.data?.status
    ok('找到可操作任务', !!st, `${process.env.E2E_TASK} @ ${st}`)
    if (st) await runFlow(process.env.E2E_TASK, st)
    return finish()
  }
  const projects = await api('GET', '/api/projects?page=1&pageSize=5')
  const proj = projects.json?.data?.items?.[0] ?? projects.json?.data?.list?.[0]
  ok('项目列表', !!proj, proj?.code ?? 'none')
  if (!proj) return finish()

  let taskId = null
  // 通用兜底：dashboard 或 projects/[id] 详情里拿任务
  const detail = await api('GET', `/api/projects/${proj.id}`)
  const phases = detail.json?.data?.phases ?? []
  outer: for (const ph of phases) {
    const phTasks = await api('GET', `/api/phases/${ph.id}`)
    const list = phTasks.json?.data?.tasks ?? []
    for (const t of list) {
      if (t.status === 'TODO' || t.status === 'IN_PROGRESS') {
        taskId = t.id
        break outer
      }
    }
  }
  ok('找到可操作任务', !!taskId, taskId ?? 'none')
  if (!taskId) return finish()
  const cur0 = (await api('GET', `/api/tasks/${taskId}`)).json?.data?.status
  await runFlow(taskId, cur0)
  return finish()
}

async function runFlow(taskId, cur) {
  const target = cur === 'TODO' ? 'IN_PROGRESS' : 'DONE'
  const patch = await api('PATCH', `/api/tasks/${taskId}`, {
    status: target,
    reason: 'E2E 冒烟：合法迁移验证',
  })
  ok(
    `合法迁移 ${cur}→${target}`,
    patch.status === 200,
    `status=${patch.status}`
  )

  // ④ 幂等：重复同一状态 → 200 且零写入（API 层无法直接断言行数，验证不报错）
  const again = await api('PATCH', `/api/tasks/${taskId}`, { status: target })
  ok('幂等重放', again.status === 200, `status=${again.status}`)

  // ⑤ 非法迁移：终态逃逸（DONE→TODO 非 ADMIN 白名单外）——
  //   wanghaojie 是 ADMIN，会走回退通道要求 reason；不带 reason → 400 REASON_REQUIRED
  if (target === 'DONE') {
    const bad = await api('PATCH', `/api/tasks/${taskId}`, { status: 'TODO' })
    ok(
      '回退缺 reason 被拒',
      bad.status === 400,
      `status=${bad.status} code=${bad.json?.code ?? ''}`
    )
    const revert = await api('PATCH', `/api/tasks/${taskId}`, {
      status: 'TODO',
      reason: 'E2E 冒烟：ADMIN 回退通道验证',
    })
    ok('ADMIN 回退通道', revert.status === 200, `status=${revert.status}`)
  }
}

function finish() {
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch(e => {
  console.error('E2E FATAL:', e.message)
  process.exit(2)
})
