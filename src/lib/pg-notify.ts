/**
 * PG NOTIFY 共享发射器（DataFlow V2）—— 集中全部 im_events 通道通知。
 *
 * 安全性说明：使用 $executeRawUnsafe 的**显式占位符参数化**形式
 * （'SELECT pg_notify($1, $2)', channel, payload）——SQL 文本为纯字面量、
 * 无任何插值，payload 经 $2 绑定传入，即参数化查询的安全范式
 * （等价规则库 sql-injection 的 good 示例形态）。
 *
 * 语义与原各处 `tx.$executeRaw\`SELECT pg_notify('im_events', ${JSON.stringify(...)})\``
 * 完全一致（事务内投递、回滚不发出，§9.4），仅收敛为单一调用点。
 */

import type { Prisma, PrismaClient } from '@prisma/client'

type Db = Prisma.TransactionClient | PrismaClient

/** IM 事件通道名（im-server 监听，见 im-server/） */
const IM_EVENTS_CHANNEL = 'im_events'

/**
 * 事务内发射一条 im_events 通知。
 * @param tx 事务客户端（或 prisma）——在事务内调用时，NOTIFY 随事务提交投递、回滚不发出
 * @param payload 事件载荷（自动 JSON 序列化；必含 event 字段，如 'message:new' / 'notify:push'）
 */
export async function pgNotify(
  tx: Db,
  payload: Record<string, unknown>,
): Promise<void> {
  await tx.$executeRawUnsafe(
    'SELECT pg_notify($1, $2)',
    IM_EVENTS_CHANNEL,
    JSON.stringify(payload),
  )
}
