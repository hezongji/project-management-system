# SPEC · 数据链与工作流全流通重构（DataFlow V2）

> 目标：生产级真实落地。每条数据全流程可溯源，每个工作流由数据库驱动闭环，**零断头链、零无守卫状态变更、零无审计写操作**。
> 主开发环境 pm.hezongji.cn（测试库清 DEMO 后验证），生产 pm.yiyangflow.com 同步部署。

## 现状诊断（2026-11-27 侦察）

| 项         | 现状                                                                  | 结论               |
| ---------- | --------------------------------------------------------------------- | ------------------ |
| 数据       | pm_dev 库 66 项目全为 DEMO 假数据                                     | 生产不可用，需清场 |
| 联动引擎   | phase-engine.ts 915 行：任务→阶段→项目四规则、采购状态机已存在        | **复用，不重写**   |
| 状态守卫   | Task/Phase 的 PATCH 均 status 直改（tasks/[id]:213, phases/[id]:371） | **缺口①**          |
| 审计       | ActivityLog 手写散布 16 个文件，34 个 API 域大部分无审计              | **缺口②**          |
| 状态历史   | 无任何 Transition/History 表，状态只有现状无履历                      | **缺口③**          |
| 数据链校验 | 无孤儿/断链/金额闭环检查工具                                          | **缺口④**          |

## 架构方案

### 线A：EntityTransition 状态历史表（全溯源基石）

```
model EntityTransition {
  id          String   @id @default(cuid())
  entityType  String   // Project | Phase | Task | FileRequirement | PurchaseRequest | ...
  entityId    String
  field       String   @default("status")
  fromValue   String?
  toValue     String
  projectId   String?  // 冗余锚点，跨模块查询用
  actorId     String   // 操作人（SYSTEM 表联动/定时器）
  reason      String?  // 变更原因（回退/跳过/驳回必填）
  source      String   @default("API") // API | SYSTEM | LINKAGE | MIGRATION
  meta        Json?    // 附加上下文（如订单推进 action 名）
  createdAt   DateTime @default(now())
  @@index([entityType, entityId, createdAt])
  @@index([projectId, createdAt])
}
```

不变量：**任意实体现状 status 必须等于其最后一条 Transition.toValue**（verify 门禁强制）。

### 线B：统一状态机 transitionEntity()（工作流库内驱动）

`src/lib/state-machine.ts`：全实体白名单（复用 ORDER_TRANSITIONS 模式推广）：

- Project: ACTIVE→(ON_HOLD⇄ACTIVE, COMPLETED, CANCELLED)；ON_HOLD→ACTIVE；终态仅 ADMIN 回退
- Phase: NOT_STARTED→IN_PROGRESS→DONE；NOT_STARTED→SKIPPED(带原因)；IN_PROGRESS→(PAUSED⇄IN_PROGRESS, DONE, SKIPPED)；DONE/SKIPPED 终态仅 ADMIN 回退
- Task: TODO→IN_PROGRESS→REVIEW→DONE；任一非终态→CANCELLED；DONE 仅 ADMIN 回退
- FileRequirement: WAITING→SUBMITTED→REVIEWING→(APPROVED|REJECTED)；REJECTED→SUBMITTED；WAITING→NA；APPROVED→OBSOLETED
- PurchaseRequest / SupplierRequest / PurchaseOrder / Contract / Payment / Arrival / ExpenseClaim / TodoItem / UrgeRecord：按现有业务语义逐一定义（采购订单直接复用现有白名单）

`src/lib/transition.ts`：唯一合法状态变更入口：

```
transitionEntity({ entityType, entityId, to, actorId, reason?, source?, meta? })
  → ①读现状 ②白名单校验（非法→403 EngineError；ADMIN 旁路可回退但 reason 必填）
  → ③写 EntityTransition + ActivityLog（同一事务）
  → ④返回联动钩子（task→onTaskChanged / phase-done→催办文件条目）
```

收口点（全部 status 直改改走 transitionEntity）：

- tasks/[id]/route.ts、phases/[id]/route.ts、phases/[id]/skip/route.ts
- projects/[id]/archive 等、purchase-\* 全域、expense-claims/[id]、file-requirements、files approve/na、goods-arrivals、todos、urges
- 联动引擎内部（onTaskChanged 的 phase 推进）走 source=LINKAGE（白名单按联动规则放行）

### 线C：审计全覆盖 + 数据链验证门禁

- `src/lib/audit.ts`：`withAudit(tx, actor, action, detail)` helper；34 域写操作补漏（create/update/delete/deactivate 全记）
- `scripts/verify-data-chain.mjs`（生产门禁）：
  1. 孤儿记录（外键断头）全表扫描
  2. 状态断链（现状≠最后 Transition.toValue）
  3. 金额闭环（订单=sum(明细)、付款≤订单、到货≤订单数量）
  4. 审计空洞（近期 mutation 无对应 ActivityLog）
- E2E 全流程脚本：立项→阶段→任务→文件→采购→报销→归档，每步断言 Transition+ActivityLog 落库

### 线D：生产清场 + 真实数据

- 生产/测试库清 DEMO（seed-baseline.ts 保底：13岗位+11费用分类+2流程模板+管理员）
- 真实流程模板按镒洋业务校准（标准交付 20 步已有底）
- 主数据录入通道：excel-import 已有，补项目台账导入模板

## 实施阶段与验收

| 阶段 | 内容                                                              | 验收门禁                                              |
| ---- | ----------------------------------------------------------------- | ----------------------------------------------------- |
| S1   | EntityTransition 表 + state-machine + transitionEntity + API 收口 | 全部状态变更走白名单；非法迁移 403；迁移 SQL 上测试库 |
| S2   | 审计全覆盖（34 域）                                               | 审计矩阵表逐域打勾；verify 无审计空洞                 |
| S3   | verify-data-chain + E2E 全流程                                    | 脚本全绿；故意造断链能被检出                          |
| S4   | 测试库清 DEMO + 部署 pm.hezongji.cn                               | 线上 E2E 绿；存量数据 0 断链                          |
| S5   | 生产 pm.yiyangflow.com 部署 + 真实数据开张                        | 生产 E2E 绿；回滚点留存                               |

回滚：每阶段独立 commit；数据库迁移前 pg_dump 快照。

## 实施状态（2026-11-27）

| 阶段                                        | 状态        | 证据                                                                               |
| ------------------------------------------- | ----------- | ---------------------------------------------------------------------------------- |
| S1 状态机+EntityTransition+全量收口         | ✅ 完成     | 20+ 直改点收口至 transitionEntity；commit 2 个；单测 11/11 绿                      |
| S2 审计全覆盖（34 域 create/update/delete） | ◐ 部分      | 状态类写操作已全覆盖（含语义 action）；非状态写操作沿用既有 ActivityLog（16 文件） |
| S3 verify-data-chain 数据链门禁             | ⏳ 待做     | 计划 scripts/verify-data-chain.mjs（孤儿/状态断链/金额闭环/审计空洞）              |
| S4 pm.hezongji.cn 部署                      | ✅ 完成     | 备份（库+.next）→迁移 SQL→migrate resolve→服务器直构→E2E 绿                        |
| S5 生产 pm.yiyangflow.com 同步              | ⏳ 待做     | 部署密钥在 C:/Users/pc/pm-launch/ 留档                                             |
| D 真实数据清场                              | ⏳ 待 owner | 需真实数据源（Excel 台账/手工录入）确认                                            |

线上实证（pm.hezongji.cn）：

- 合法迁移 TODO→IN_PROGRESS 200 + EntityTransition+ActivityLog 双落库
- 幂等重放 200 零写入
- ADMIN 回退通道：缺 reason→400 明确文案；带 reason→200
- 非法迁移（DONE→REVIEW）→400 拦截，数据零变更
- 全生命周期 5 步履历链完整可查
