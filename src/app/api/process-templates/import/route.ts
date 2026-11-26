/**
 * /api/process-templates/import —— ★ DataFlow V2 模板导入（2026-11-27）
 *
 * POST  ADMIN  上传项目模板 JSON（pm-project-template/v1 格式，如
 *             「项目模板_饮料产线标准交付20阶段.json」）→ 入库为可复用 ProcessTemplate。
 *
 * 接受的 JSON 结构（与 export-one-project.sql 导出的模板视图对齐）：
 * {
 *   "name": "模板名", "description": "…(可选，存入首个阶段的 remark? 否——仅导入日志)",
 *   "stages": [{
 *     "order": 1, "code": "PH01"(忽略，按 order 重编), "name": "商务拜访",
 *     "ownerJobTitle": "商务工程师"|null,
 *     "checklist": ["..."] 或 [{text, checked,...}](自动剥成 text[]),
 *     "tasks": [{ "title": "...", "priority": "HIGH" }],
 *     "deliverables": [{ "name": "...", "required": true, "purpose": "报审" }]
 *   }]
 * }
 *
 * 规则：
 *  - stages 按 order 排序后重编 1..n（normalizeStages，phase-engine 依赖连续 order 生成 PHxx）
 *  - checklist 双形态归一：Phase 导出形 [{text,checked,checkedBy,checkedAt}] → 只取 text；
 *    模板形 string[] 原样通过（脏条目剔除，不报错）
 *  - deliverables 的 code 字段忽略（实例化时按 PROJ-PHxx-E-00N 规则重新生成）
 *  - ownerJobTitle 非空时必须存在于岗位字典（与 POST /process-templates 同口径）
 *  - 同名模板 → 409（防重复导入；改名后重传即可）
 *  - 幂等重放：409 不产生任何写入
 */

import { NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import {
  apiHandler,
  created,
  requireAuth,
  requireRole,
  ApiError,
} from '@/lib/api-helpers'
import {
  deliverableSchema,
  templateTaskSchema,
  normalizeStages,
} from '@/lib/template-schemas'
import type { Prisma } from '@prisma/client'

export const dynamic = 'force-dynamic'

/** 导入文件 schema：宽松接收（checklist 双形态/code 忽略/deliverables 放宽 code） */
const importStageSchema = z.object({
  order: z.number().int().min(1).max(99).optional(),
  code: z.string().optional(), // 兼容导出格式，导入时忽略（按 order 重编）
  name: z.string().trim().min(1, '阶段名称不能为空').max(100),
  ownerJobTitle: z.string().trim().max(50).nullable().optional(),
  checklist: z
    .array(z.union([z.string(), z.object({ text: z.string() })]))
    .max(99)
    .nullable()
    .optional(),
  tasks: z.array(templateTaskSchema).max(99).nullable().optional(),
  deliverables: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        code: z.string().optional(), // 导出带出的编号，导入忽略
        required: z.boolean().optional(),
        purpose: z.string().trim().max(50).nullable().optional(),
        scope: z.enum(['PUBLIC', 'RESTRICTED', 'PRIVATE']).optional(),
      })
    )
    .max(50)
    .nullable()
    .optional(),
})

const importSchema = z.object({
  name: z.string().trim().min(1, '模板名称不能为空').max(100),
  isDefault: z.boolean().optional().default(false),
  description: z.string().max(500).optional(), // 仅审计留痕，不落库
  stages: z.array(importStageSchema).min(1, '模板至少需要一个阶段').max(99),
})

/** checklist 双形态归一：[{text,...}] → [text]；string[] 直通；脏条目剔除 */
function normalizeChecklist(
  raw: z.infer<typeof importStageSchema>['checklist']
): string[] {
  if (!raw) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      const t = item.trim()
      if (t) out.push(t)
    } else if (item && typeof item.text === 'string' && item.text.trim()) {
      out.push(item.text.trim())
    }
  }
  return out.slice(0, 50)
}

export const POST = apiHandler(async (request: NextRequest) => {
  const user = requireAuth(request)
  requireRole(user, 'ADMIN')

  const raw = await request.json().catch(() => {
    throw ApiError.badRequest('请求体必须是 JSON（模板文件内容）')
  })
  const body = importSchema.parse(raw)

  // 同名防重
  const dup = await prisma.processTemplate.findFirst({
    where: { name: body.name },
    select: { id: true },
  })
  if (dup) {
    throw ApiError.badRequest(
      `同名模板已存在：「${body.name}」（如需重导请先改名或删除旧模板）`
    )
  }

  // 岗位合法性（与 POST 同口径）
  const jobTitles = new Set(
    (await prisma.jobTitle.findMany({ select: { name: true } })).map(
      t => t.name
    )
  )
  for (const s of body.stages) {
    if (s.ownerJobTitle && !jobTitles.has(s.ownerJobTitle)) {
      throw ApiError.badRequest(
        `阶段「${s.name}」的负责岗位「${s.ownerJobTitle}」不存在于岗位字典（可先清空该岗位或到组织管理添加）`
      )
    }
  }

  const stages = normalizeStages(body.stages)

  const result = await prisma.$transaction(async tx => {
    if (body.isDefault) {
      await tx.processTemplate.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      })
    }
    const template = await tx.processTemplate.create({
      data: { name: body.name, isDefault: body.isDefault },
    })
    let taskTotal = 0
    let deliverableTotal = 0
    for (const s of stages) {
      const checklist = normalizeChecklist(s.checklist)
      const deliverables = (s.deliverables ?? []).map(d => ({
        name: d.name,
        required: d.required ?? true,
        ...(d.purpose ? { purpose: d.purpose } : {}),
        ...(d.scope ? { scope: d.scope } : {}),
      }))
      const tasks = (s.tasks ?? []).map(t => ({
        title: t.title,
        priority: t.priority ?? 'MEDIUM',
      }))
      taskTotal += tasks.length
      deliverableTotal += deliverables.length
      await tx.templateStage.create({
        data: {
          templateId: template.id,
          name: s.name,
          order: s.order,
          ownerJobTitle: s.ownerJobTitle || null,
          // SAFETY: 三组数组均为上方归一化产物（{name/required/purpose/scope}、string[]、
          // {title/priority}），纯可序列化字面量，满足 Prisma.InputJsonValue 结构
          ...(deliverables.length > 0
            ? { deliverables: deliverables as unknown as Prisma.InputJsonValue }
            : {}),
          ...(checklist.length > 0
            ? { checklist: checklist as unknown as Prisma.InputJsonValue }
            : {}),
          ...(tasks.length > 0
            ? { tasks: tasks as unknown as Prisma.InputJsonValue }
            : {}),
        },
      })
    }
    // 审计（全局操作：projectId=null）
    await tx.activityLog.create({
      data: {
        projectId: null,
        userId: user.userId,
        action: 'process-template.import',
        detail: {
          templateId: template.id,
          name: body.name,
          stages: stages.length,
          tasks: taskTotal,
          deliverables: deliverableTotal,
          ...(body.description ? { description: body.description } : {}),
        },
      },
    })
    return { template, stageCount: stages.length, taskTotal, deliverableTotal }
  })

  return created(
    {
      id: result.template.id,
      name: result.template.name,
      isDefault: result.template.isDefault,
      stageCount: result.stageCount,
      taskCount: result.taskTotal,
      deliverableCount: result.deliverableTotal,
    },
    `模板已导入：${result.stageCount} 阶段 / ${result.taskTotal} 预建任务 / ${result.deliverableTotal} 交付物`
  )
})
