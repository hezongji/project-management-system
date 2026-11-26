/**
 * 状态迁移统一执行入口（DataFlow V2 · 线B）—— 见 docs/SPEC-DATAFLOW-V2.md
 *
 * 全系统唯一合法的状态变更路径：
 *   读取现状 → assertTransition 白名单校验 → 更新实体 status
 *   → 同事务落 EntityTransition（全履历）+ ActivityLog（人操作审计）
 *
 * 使用方式（在既有 API 的事务内）：
 *   const { from, changed } = await transitionEntity(tx, {
 *     entityType: 'Task', entityId: id, to: body.status,
 *     actorId: auth.userId, isAdmin: auth.role === 'ADMIN',
 *     reason: body.reason,
 *   })
 *
 * 设计要点：
 *   - 幂等：from === to 时跳过更新与记录（changed=false），调用方无需前置判重；
 *   - actorId='SYSTEM'：联动/定时器触发的迁移，只落 EntityTransition
 *     （ActivityLog.userId 有 User 外键，SYSTEM 无对应用户）；人操作恒传真实 userId；
 *   - projectId 锚点：直接挂项目的实体冗余存储；PurchaseContract/Payment 经
 *     orderId 解析；UrgeRecord 自带 projectId；无项目实体（无）为 null；
 *   - 不在此处触发联动钩子（onTaskChanged 等）——联动时机与语义由调用方
 *     （API 层 / phase-engine）决定，本模块只保证「变更+留痕」原子性。
 */

import type { Prisma, PrismaClient } from '@prisma/client'
import {
  assertTransition,
  TransitionError,
  type TransitionableEntity,
} from './state-machine'

type Db = Prisma.TransactionClient | PrismaClient

// ─── EntityTransition 写入的本地结构视图（DataFlow V2）───

/**
 * EntityTransition 行（本地定义，与 prisma/schema.prisma 同名 model 字段对齐；
 * schema 演进时同步此处，S3 E2E 门禁 scripts/verify-data-chain + 全流程脚本兜底防漂移）。
 * 仅使用新旧生成类型均存在的 Prisma.InputJsonValue，不依赖生成端新类型。
 */
interface EntityTransitionRow {
  entityType: string
  entityId: string
  field?: string
  fromValue?: string | null
  toValue: string
  projectId?: string | null
  actorId: string
  reason?: string | null
  source?: string
  meta?: Prisma.InputJsonValue | undefined
}

/**
 * 生成客户端 entityTransition delegate 的最小本地视图。
 * SAFETY: prisma generate 后 TransactionClient 含 entityTransition delegate
 * （.prisma/client index.d.ts 实证）；此处结构断言仅隔离生成类型版本差异，
 * tsc -p tsconfig.json 全绿为权威门禁。
 */
interface EntityTransitionDb {
  entityTransition: {
    create(args: { data: EntityTransitionRow }): Promise<unknown>
  }
}

/**
 * 各实体 delegate 的最小本地视图（仅 update(status)）。
 * SAFETY: 动态 delegate 名（DELEGATE 映射）无法静态索引生成类型；各模型 update
 * 的 data.status 均为枚举/String 字段，{ status: string } 结构兼容；schema 演进由
 * prisma generate + tsc 全量校验兼 S3 E2E 门禁兑底。
 */
interface StatusUpdateDb {
  [delegate: string]: {
    update(args: {
      where: { id: string }
      data: { status: string }
    }): Promise<unknown>
  }
}

/**
 * 直接写入一条 EntityTransition（共享 seam：初始态留痕/批量补录用；
 * 状态变更主路径请用 transitionEntity，勿直用本函数）。
 */
export async function insertEntityTransition(
  db: Db,
  data: EntityTransitionRow
): Promise<void> {
  // SAFETY: 同上 EntityTransitionDb——结构断言隔离生成类型版本差异，tsc 全绿为权威门禁
  await (db as unknown as EntityTransitionDb).entityTransition.create({ data })
}

// ───────────────────────────── 实体元数据 ─────────────────────────────

/**
 * 各实体的状态读取与 projectId 锚点解析。
 * selectStatus 返回 { status, projectId }——projectId 由各实体按自身关系解析。
 */
const ENTITY_READERS: {
  [K in TransitionableEntity]: {
    findUnique: (
      db: Db,
      id: string
    ) => Promise<{ status: string; projectId: string | null } | null>
  }
} = {
  Project: {
    findUnique: (db, id) =>
      db.project
        .findUnique({ where: { id }, select: { id: true, status: true } })
        .then(r => (r ? { status: r.status, projectId: r.id } : null)),
  },
  Phase: {
    findUnique: (db, id) =>
      db.phase.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  Task: {
    findUnique: (db, id) =>
      db.task.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  FileRequirement: {
    findUnique: (db, id) =>
      db.fileRequirement.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  PurchaseRequest: {
    findUnique: (db, id) =>
      db.purchaseRequest.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  SupplierRequest: {
    findUnique: (db, id) =>
      db.supplierRequest.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  PurchaseOrder: {
    findUnique: (db, id) =>
      db.purchaseOrder.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  PurchaseContract: {
    findUnique: (db, id) =>
      db.purchaseContract
        .findUnique({
          where: { id },
          select: { status: true, order: { select: { projectId: true } } },
        })
        .then(r =>
          r ? { status: r.status, projectId: r.order.projectId } : null
        ),
  },
  PurchasePayment: {
    findUnique: (db, id) =>
      db.purchasePayment
        .findUnique({
          where: { id },
          select: { status: true, order: { select: { projectId: true } } },
        })
        .then(r =>
          r ? { status: r.status, projectId: r.order.projectId } : null
        ),
  },
  GoodsArrival: {
    findUnique: (db, id) =>
      db.goodsArrival.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  ExpenseClaim: {
    findUnique: (db, id) =>
      db.expenseClaim.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
  UrgeRecord: {
    findUnique: (db, id) =>
      db.urgeRecord.findUnique({
        where: { id },
        select: { status: true, projectId: true },
      }),
  },
}

/** Prisma delegate 名（小写开头）——update 用 */
const DELEGATE: Record<TransitionableEntity, string> = {
  Project: 'project',
  Phase: 'phase',
  Task: 'task',
  FileRequirement: 'fileRequirement',
  PurchaseRequest: 'purchaseRequest',
  SupplierRequest: 'supplierRequest',
  PurchaseOrder: 'purchaseOrder',
  PurchaseContract: 'purchaseContract',
  PurchasePayment: 'purchasePayment',
  GoodsArrival: 'goodsArrival',
  ExpenseClaim: 'expenseClaim',
  UrgeRecord: 'urgeRecord',
}

// ───────────────────────────── 执行入口 ─────────────────────────────

export interface TransitionOptions {
  entityType: TransitionableEntity
  entityId: string
  /** 目标状态 */
  to: string
  /** 操作人 userId；联动/定时器传 'SYSTEM' */
  actorId: string
  /** 变更原因（跳过/取消/驳回/作废/回退必填，白名单层校验） */
  reason?: string | null
  /** 变更来源：API（默认）| SYSTEM | LINKAGE | MIGRATION */
  source?: 'API' | 'SYSTEM' | 'LINKAGE' | 'MIGRATION'
  /** 附加上下文（如采购推进 action 名、联动触发源） */
  meta?: Record<string, unknown>
  /** ADMIN 回退通道开关（调用方从 auth 角色解析后传入） */
  isAdmin?: boolean
  /** 语义化 ActivityLog action（默认 `${delegate}.transition`；如 file.approve / phase.done） */
  activityAction?: string
}

export interface TransitionResult {
  from: string
  to: string
  changed: boolean
  projectId: string | null
}

/**
 * 执行一次状态迁移（唯一合法入口）。
 * 幂等：现状已等于目标状态时直接返回 changed=false，不产生任何写入。
 */
export async function transitionEntity(
  db: Db,
  opts: TransitionOptions
): Promise<TransitionResult> {
  const { entityType, entityId, to, actorId } = opts
  const reader = ENTITY_READERS[entityType]
  const current = await reader.findUnique(db, entityId)
  if (!current) {
    throw new TransitionError(
      404,
      `${entityType} 不存在：${entityId}`,
      'NOT_FOUND'
    )
  }
  if (current.status === to) {
    return { from: to, to, changed: false, projectId: current.projectId }
  }

  assertTransition(entityType, current.status, to, {
    isAdmin: opts.isAdmin,
    reason: opts.reason,
    source: opts.source,
  })

  const from = current.status
  // SAFETY: 同上 StatusUpdateDb——结构断言隔离动态 delegate 索引，tsc 全绿为权威门禁
  await (db as unknown as StatusUpdateDb)[DELEGATE[entityType]].update({
    where: { id: entityId },
    data: { status: to },
  })

  // SAFETY: 生成客户端含 entityTransition delegate（.prisma/client index.d.ts 实证）；
  // 结构断言仅隔离生成类型版本差异（EntityTransitionDb 本地视图），tsc 全绿为权威门禁
  await (db as unknown as EntityTransitionDb).entityTransition.create({
    data: {
      entityType,
      entityId,
      field: 'status',
      fromValue: from,
      toValue: to,
      projectId: current.projectId,
      actorId,
      reason: opts.reason?.trim() || null,
      source: opts.source ?? 'API',
      meta: (opts.meta ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  })

  // 人操作同步落 ActivityLog（SYSTEM 无对应用户，跳过——EntityTransition 已留全履历）
  if (actorId !== 'SYSTEM') {
    await db.activityLog.create({
      data: {
        projectId: current.projectId,
        userId: actorId,
        action: opts.activityAction ?? `${DELEGATE[entityType]}.transition`,
        detail: {
          entityId,
          field: 'status',
          from,
          to,
          reason: opts.reason?.trim() || null,
          source: opts.source ?? 'API',
          ...opts.meta,
        },
      },
    })
  }

  return { from, to, changed: true, projectId: current.projectId }
}

export { TransitionError } from './state-machine'

// lint-refresh: prisma client regenerated (EntityTransition model)
