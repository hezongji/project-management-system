/**
 * 状态机白名单（DataFlow V2 · 线B）—— 见 docs/SPEC-DATAFLOW-V2.md
 *
 * 全系统唯一合法状态迁移定义。任何实体状态变更必须经 assertTransition 校验
 * （唯一执行入口 src/lib/transition.ts#transitionEntity）。
 *
 * 设计规则：
 *   1. 白名单与现有业务语义对齐（phase-engine 四规则 / purchase-workflow
 *      ORDER_TRANSITIONS / file-review 审核流），不破坏既有合法操作；
 *   2. 终态（DONE / CANCELLED / COMPLETED / VOIDED / PAID …）普通角色不可迁出；
 *   3. ADMIN 回退通道：终态 → 任意非终态，reason 必填（生产误操作兜底）；
 *   4. 本模块纯逻辑、零 next/server 与 prisma 依赖，可独立单测。
 */

// ───────────────────────────── 实体类型 ─────────────────────────────

export type TransitionableEntity =
  | 'Project'
  | 'Phase'
  | 'Task'
  | 'FileRequirement'
  | 'PurchaseRequest'
  | 'SupplierRequest'
  | 'PurchaseOrder'
  | 'PurchaseContract'
  | 'PurchasePayment'
  | 'GoodsArrival'
  | 'ExpenseClaim'
  | 'UrgeRecord'

// ───────────────────────────── 白名单 ─────────────────────────────

export const TRANSITIONS: Record<
  TransitionableEntity,
  Record<string, string[]>
> = {
  Project: {
    ACTIVE: ['ON_HOLD', 'COMPLETED', 'CANCELLED'],
    ON_HOLD: ['ACTIVE', 'CANCELLED'],
    COMPLETED: [],
    CANCELLED: [],
  },
  Phase: {
    // DONE/SKIPPED 为终态；手动直接 DONE 是负责人确认的快通道（现有 API 语义）
    NOT_STARTED: ['IN_PROGRESS', 'DONE', 'SKIPPED', 'PAUSED'],
    IN_PROGRESS: ['DONE', 'SKIPPED', 'PAUSED'],
    PAUSED: ['IN_PROGRESS', 'DONE', 'SKIPPED'],
    DONE: [],
    SKIPPED: [],
  },
  Task: {
    TODO: ['IN_PROGRESS', 'DONE', 'CANCELLED'],
    IN_PROGRESS: ['REVIEW', 'DONE', 'CANCELLED'],
    REVIEW: ['IN_PROGRESS', 'DONE', 'CANCELLED'],
    DONE: [],
    CANCELLED: [],
  },
  FileRequirement: {
    // 与 file-review.ts 业务语义对齐：SUBMITTED 可直批/直驳（REVIEWABLE_STATUSES）；
    // NA（不适用）/OBSOLETED（作废）从活跃态可达，均需 reason；
    // SUBMITTED→WAITING 仅用于「提交文件被全部删除」的一致性回退（files/[id] DELETE）
    WAITING: ['SUBMITTED', 'NA', 'OBSOLETED'],
    SUBMITTED: [
      'REVIEWING',
      'APPROVED',
      'REJECTED',
      'NA',
      'OBSOLETED',
      'WAITING',
    ],
    REVIEWING: ['APPROVED', 'REJECTED'],
    REJECTED: ['SUBMITTED', 'OBSOLETED'], // 驳回修改后重提；或直接作废
    APPROVED: ['OBSOLETED'], // 已批准文件作废（带原因）
    NA: [],
    OBSOLETED: [],
  },
  PurchaseRequest: {
    DRAFT: ['SUBMITTED'],
    // ★ 2026-12-02 super-agent 巡检修复（bug #3）：补 SUBMITTED→DECOMPOSED 边。
    //   import / supplier-requests POST / [id] decompose 三处业务门槛均已允许从 SUBMITTED 直接分解，
    //   但白名单缺边导致 transitionEntity 恒 403（import 路由从未成功过）。跳过受理直接分解是合法业务。
    SUBMITTED: ['PROCESSING', 'DECOMPOSED', 'REJECTED'],
    REJECTED: ['SUBMITTED'], // 驳回修改后重提
    PROCESSING: ['DECOMPOSED', 'REJECTED'],
    DECOMPOSED: ['COMPLETED', 'REJECTED'],
    COMPLETED: [],
  },
  SupplierRequest: {
    DRAFT: ['PUBLISHED', 'QUOTED', 'CANCELLED'], // QUOTED=草稿直接录入报价（[id] quote 动作）
    PUBLISHED: ['QUOTED', 'ORDERED', 'CANCELLED'], // ORDERED=导入/生成时直接转单
    QUOTED: ['ORDERED', 'CANCELLED'],
    ORDERED: [],
    CANCELLED: [],
  },
  // 与 purchase-workflow.ts ORDER_TRANSITIONS 完全一致（单一事实源见该文件；
  // 此处显式展开避免跨模块 import 造成的循环依赖）
  PurchaseOrder: {
    DRAFT: ['CONTRACT_PENDING', 'CANCELLED'],
    CONTRACT_PENDING: ['CONFIRMED', 'CANCELLED'],
    CONFIRMED: ['ORDERED', 'CANCELLED'],
    ORDERED: ['PREPARING', 'PARTIAL', 'COMPLETED', 'CANCELLED'], // 到货可先于付款登记
    PREPARING: ['SHIPPED', 'PARTIAL', 'COMPLETED', 'CANCELLED'],
    SHIPPED: ['PARTIAL', 'COMPLETED', 'CANCELLED'], // 一次收齐直 COMPLETED
    PARTIAL: ['COMPLETED', 'CANCELLED'],
    COMPLETED: [],
    CANCELLED: [],
  },
  PurchaseContract: {
    PENDING: ['CONFIRMED', 'VOIDED'],
    CONFIRMED: ['VOIDED'], // 已确认合同作废（业务可能：换签/重签）
    VOIDED: [],
  },
  PurchasePayment: {
    PLANNED: ['PAID'],
    PAID: [],
  },
  GoodsArrival: {
    PENDING: ['RECEIVED', 'PARTIAL', 'REJECTED'],
    PARTIAL: ['RECEIVED', 'REJECTED'],
    RECEIVED: [],
    REJECTED: [],
  },
  ExpenseClaim: {
    DRAFT: ['SUBMITTED'],
    SUBMITTED: ['APPROVED', 'REJECTED', 'DRAFT'], // DRAFT=报销人撤回重填（withdraw）
    REJECTED: ['SUBMITTED', 'DRAFT'], // DRAFT=驳回后重新编辑（reedit）
    APPROVED: ['PAID'],
    PAID: [],
  },
  UrgeRecord: {
    ACTIVE: ['DONE'], // 催办闭环：被催人提交交付物
    DONE: [],
  },
}

/** 终态集合（白名单空数组即终态，显式列出便于跳过与校验） */
export function isTerminal(
  entityType: TransitionableEntity,
  status: string
): boolean {
  const map = TRANSITIONS[entityType]
  if (!map) return false
  const allowed = map[status]
  return allowed !== undefined && allowed.length === 0
}

/** 各实体合法迁移列表（未知状态视为无出口，防脏数据扩散） */
export function allowedTargets(
  entityType: TransitionableEntity,
  from: string
): string[] {
  return TRANSITIONS[entityType]?.[from] ?? []
}

// ───────────────────────────── 校验入口 ─────────────────────────────

export class TransitionError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code = 'BAD_REQUEST') {
    super(message)
    this.name = 'TransitionError'
    this.status = status
    this.code = code
  }
}

export interface AssertOptions {
  /** 操作者是否 ADMIN（GlobalRole.ADMIN，终态回退通道） */
  isAdmin?: boolean
  /** 变更原因（回退/跳过/作废/驳回必填） */
  reason?: string | null
  /** 联动来源（LINKAGE 允许引擎自动规则；语义上仍须在白名单内） */
  source?: string
}

/** 需要强制填写原因的迁移（生产留痕） */
const REASON_REQUIRED: { from?: string; to: string }[] = [
  { to: 'SKIPPED' },
  { to: 'CANCELLED' },
  { to: 'REJECTED' },
  { to: 'OBSOLETED' },
  { to: 'VOIDED' },
  { to: 'NA' },
]

export function reasonRequired(from: string, to: string): boolean {
  return REASON_REQUIRED.some(
    r => r.to === to && (r.from === undefined || r.from === from)
  )
}

/**
 * 校验一次状态迁移是否合法。非法抛 TransitionError（路由层转 4xx）。
 * 合法返回 void；幂等迁移（from === to）由调用方先行短路，不进本函数。
 */
export function assertTransition(
  entityType: TransitionableEntity,
  from: string,
  to: string,
  opts: AssertOptions = {}
): void {
  const map = TRANSITIONS[entityType]
  if (!map) {
    throw new TransitionError(
      500,
      `实体 ${entityType} 未注册状态机`,
      'NO_STATE_MACHINE'
    )
  }
  if (!(from in map)) {
    throw new TransitionError(
      409,
      `${entityType} 现状 ${from} 不在状态机定义中（疑似脏数据），拒绝迁移`,
      'DIRTY_STATE'
    )
  }
  if (!(to in map)) {
    throw new TransitionError(
      400,
      `目标状态 ${to} 不是 ${entityType} 的合法状态`,
      'INVALID_TARGET'
    )
  }

  const allowed = map[from]
  if (allowed.includes(to)) {
    if (reasonRequired(from, to) && !opts.reason?.trim()) {
      throw new TransitionError(
        400,
        `${entityType} ${from}→${to} 必须填写原因（reason）`,
        'REASON_REQUIRED'
      )
    }
    return
  }

  // 白名单外：仅 ADMIN 回退通道（终态 → 任意非终态）
  if (
    opts.isAdmin &&
    isTerminal(entityType, from) &&
    !isTerminal(entityType, to)
  ) {
    if (!opts.reason?.trim()) {
      throw new TransitionError(
        400,
        '管理员回退必须填写原因（reason）',
        'REASON_REQUIRED'
      )
    }
    return
  }

  throw new TransitionError(
    403,
    `${entityType} 不允许 ${from}→${to}` +
      (opts.isAdmin
        ? '（回退仅限终态→非终态）'
        : `，合法目标：${allowed.join(' / ')}`),
    'ILLEGAL_TRANSITION'
  )
}
