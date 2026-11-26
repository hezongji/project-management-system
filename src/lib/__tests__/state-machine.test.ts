/**
 * 状态机白名单单测（DataFlow V2 · S1）—— 见 docs/SPEC-DATAFLOW-V2.md
 * 覆盖：合法迁移放行 / 非法迁移 403 / 终态封锁 / ADMIN 回退通道 / reason 强制 /
 *       采购订单链与 purchase-workflow.ORDER_TRANSITIONS 一致性（防双源漂移）。
 */

import {
  TRANSITIONS,
  assertTransition,
  allowedTargets,
  isTerminal,
  reasonRequired,
  TransitionError,
  type TransitionableEntity,
} from '../state-machine'
import { ORDER_TRANSITIONS } from '../purchase-workflow'
import type { PurchaseOrderStatus } from '@prisma/client'

describe('state-machine 白名单核心规则', () => {
  it('合法迁移放行', () => {
    expect(() => assertTransition('Task', 'TODO', 'IN_PROGRESS')).not.toThrow()
    expect(() => assertTransition('Task', 'REVIEW', 'DONE')).not.toThrow()
    expect(() => assertTransition('Phase', 'NOT_STARTED', 'DONE')).not.toThrow()
    expect(() => assertTransition('Project', 'ACTIVE', 'ON_HOLD')).not.toThrow()
    expect(() =>
      assertTransition('PurchaseOrder', 'SHIPPED', 'COMPLETED')
    ).not.toThrow()
    expect(() =>
      assertTransition('FileRequirement', 'SUBMITTED', 'APPROVED')
    ).not.toThrow()
  })

  it('非法迁移拒绝（403 ILLEGAL_TRANSITION）', () => {
    // Task 终态复活（普通角色）
    expect(() => assertTransition('Task', 'DONE', 'IN_PROGRESS')).toThrow(
      TransitionError
    )
    try {
      assertTransition('Task', 'CANCELLED', 'TODO')
      fail('should throw')
    } catch (e) {
      const err = e as TransitionError
      expect(err.status).toBe(403)
      expect(err.code).toBe('ILLEGAL_TRANSITION')
    }
    // Project 跨态跳跃
    expect(() => assertTransition('Project', 'COMPLETED', 'ACTIVE')).toThrow(
      /不允许/
    )
    // Phase 倒退
    expect(() => assertTransition('Phase', 'DONE', 'IN_PROGRESS')).toThrow(
      TransitionError
    )
  })

  it('终态识别', () => {
    expect(isTerminal('Task', 'DONE')).toBe(true)
    expect(isTerminal('Task', 'CANCELLED')).toBe(true)
    expect(isTerminal('Task', 'IN_PROGRESS')).toBe(false)
    expect(isTerminal('PurchaseOrder', 'COMPLETED')).toBe(true)
    expect(isTerminal('PurchaseOrder', 'PARTIAL')).toBe(false)
  })

  it('ADMIN 回退通道：终态→非终态放行且 reason 必填', () => {
    // 无 reason → 拒绝
    expect(() =>
      assertTransition('Task', 'DONE', 'IN_PROGRESS', { isAdmin: true })
    ).toThrow(/原因/)
    // 有 reason → 放行
    expect(() =>
      assertTransition('Task', 'DONE', 'IN_PROGRESS', {
        isAdmin: true,
        reason: '误操作回退',
      })
    ).not.toThrow()
    // ADMIN 也不能把非终态跳到白名单外（回退仅限终态）
    expect(() =>
      assertTransition('Task', 'TODO', 'REVIEW', {
        isAdmin: true,
        reason: 'x',
      })
    ).toThrow(TransitionError)
  })

  it('reason 强制迁移清单', () => {
    expect(reasonRequired('NOT_STARTED', 'SKIPPED')).toBe(true)
    expect(reasonRequired('TODO', 'CANCELLED')).toBe(true)
    expect(reasonRequired('SUBMITTED', 'REJECTED')).toBe(true)
    expect(reasonRequired('APPROVED', 'OBSOLETED')).toBe(true)
    expect(reasonRequired('WAITING', 'NA')).toBe(true)
    expect(reasonRequired('PENDING', 'VOIDED')).toBe(true)
    expect(reasonRequired('TODO', 'IN_PROGRESS')).toBe(false)
    // 跳过/取消不带 reason → 400
    expect(() => assertTransition('Task', 'TODO', 'CANCELLED')).toThrow(
      /必须填写原因/
    )
    expect(() =>
      assertTransition('Phase', 'NOT_STARTED', 'SKIPPED', {
        reason: '客户取消该阶段',
      })
    ).not.toThrow()
  })

  it('脏状态防御（现状不在状态机 → 409 DIRTY_STATE）', () => {
    expect(() => assertTransition('Task', 'WEIRD', 'DONE')).toThrow(
      TransitionError
    )
    try {
      assertTransition('Phase', 'GHOST', 'DONE')
      fail('should throw')
    } catch (e) {
      expect((e as TransitionError).code).toBe('DIRTY_STATE')
    }
  })

  it('非法目标状态 → 400 INVALID_TARGET', () => {
    try {
      assertTransition('Task', 'TODO', 'WEIRD')
      fail('should throw')
    } catch (e) {
      expect((e as TransitionError).status).toBe(400)
      expect((e as TransitionError).code).toBe('INVALID_TARGET')
    }
  })
})

describe('与 purchase-workflow 单一事实源一致性', () => {
  it('PurchaseOrder 白名单与 ORDER_TRANSITIONS 完全一致', () => {
    const statuses = Object.keys(ORDER_TRANSITIONS) as PurchaseOrderStatus[]
    expect(statuses.length).toBeGreaterThan(0)
    for (const from of statuses) {
      expect(allowedTargets('PurchaseOrder', from).sort()).toEqual(
        [...ORDER_TRANSITIONS[from]].sort()
      )
    }
  })
})

describe('全实体白名单结构完整性', () => {
  const entities = Object.keys(TRANSITIONS) as TransitionableEntity[]

  it('12 个实体全部注册', () => {
    expect(entities.length).toBe(12)
    expect(entities).toEqual(
      expect.arrayContaining([
        'Project',
        'Phase',
        'Task',
        'FileRequirement',
        'PurchaseRequest',
        'SupplierRequest',
        'PurchaseOrder',
        'PurchaseContract',
        'PurchasePayment',
        'GoodsArrival',
        'ExpenseClaim',
        'UrgeRecord',
      ])
    )
  })

  it('每个实体至少有一个非终态与一个终态（可开始也可结束）', () => {
    for (const e of entities) {
      const statuses = Object.keys(TRANSITIONS[e])
      const terminals = statuses.filter(s => isTerminal(e, s))
      const nonTerminals = statuses.filter(s => !isTerminal(e, s))
      expect(terminals.length).toBeGreaterThanOrEqual(1)
      expect(nonTerminals.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('白名单目标均为已注册状态（无悬空指向）', () => {
    for (const e of entities) {
      const statuses = new Set(Object.keys(TRANSITIONS[e]))
      for (const targets of Object.values(TRANSITIONS[e])) {
        for (const t of targets) {
          expect(statussHas(statuses, t)).toBe(true)
        }
      }
    }
  })
})

function statussHas(set: Set<string>, v: string): boolean {
  return set.has(v)
}
