# Super-agent 实例记录（2026-12-01）

第一条在 Pi 内跑通的事件驱动工单流水线，落点 `pm.hezongji.cn`。

## 链路

| 环节   | 落地物                                                                               |
| ------ | ------------------------------------------------------------------------------------ |
| Source | `~/.pi/superagent/source_github.py`（GitHub REST 轮询，确定性准入层）                |
| Policy | `~/.pi/superagent/policy.md`（accept / stop / attach / ignore 四决策，三事实闸门）   |
| Router | 常驻 Pi 会话 + `/sa on` 守护扩展 `~/.pi/agent/extensions/superagent-source/index.ts` |
| Worker | 子代理，独立工作副本 `Temp/sa-w1`（base = main），不碰主工作区                       |
| 交付   | 分支 + PR + issue 评论                                                               |
| 部署   | `git archive → scp → 服务器直构 → systemctl restart pm-app`                          |

## 本次真实工单（issue #1）

非法枚举 query 参数被直接强转进 Prisma 过滤，抛错被兜成 500：

```
GET /api/purchase-orders?status=NOT_A_STATUS  → 500
```

修复：新增 `parseEnumParam(raw, allowed, label)`（`src/lib/api-helpers.ts`），非法值走 `ApiError.badRequest` → 400 并列出允许值；允许值取运行时 `Object.values(Enum)`，不手维护清单。6 处全部接入：

- `src/app/api/purchase-orders/route.ts`（status / category）
- `src/app/api/purchase-requests/route.ts`（status / category）
- `src/app/api/supplier-requests/route.ts`（status / category）

## 验收证据

- `npx tsc --noEmit` exit 0
- 仓外断言 49/49（非法值 400 且 `findMany` 未调用；合法值 200 且 where 命中；空值原行为）
- 线上：非法 → 400（含允许值）、`DRAFT` → 200、不传 → 200、`category=BAD_CAT` → 400
- 182 次畸形入参探测：**0 个 5xx**（修复前 1 个）
- 全链路 e2e：**39/39 PASS**
- 回滚点：`/opt/pm-app/.next.bak-enum-1201`

## 两条踩过的坑（写给下一个人）

1. **幂等键必须带 repo**：`issue-<n>-created` 这种键在换仓后会把新仓的同号 issue 当重复吞掉。正确形态 `{repo}#issue-{n}-created`。
2. **fine-grained PAT 不隐含写权限**：`contents:write` 能 push 能建 issue，但 `POST /pulls`、`POST /issues/N/comments` 会 403，需单独勾 `pull_requests:write` / `issues:write`。响应头 `x-accepted-github-permissions` 会直接告诉你缺哪一项。

## 2026-12-02 工单 #2：美佳电气清单全链路（94 行 / 13 品牌 / 13 单）→ 发现并修复 2 个数据正确性 bug

| bug | 位置 | 现象 | 根因 | 修复 commit |
|---|---|---|---|---|
| #2 | `ai-import/route.ts` + `import/route.ts` | 94 行清单导入后 allocatedQty 随机漏回写 25~85 行，SR 溯源 itemId 错行 | `include: { items: true }` 无 orderBy，下游按 idx 对应 body.rows；PurchaseRequestItem 无 createdAt | dddf31b（`orderBy: { id: 'asc' }`，cuid 单调已用生产库验证） |
| #3 | `state-machine.ts` PurchaseRequest | `POST /purchase-requests/import` 从未成功（403）；SUBMITTED 态清单 decompose / 带 requestId 建 SR 均 403 | 业务门槛三处均允许 SUBMITTED→DECOMPOSED，白名单缺边 | bfb745e |

验证：meijia-purchase-e2e 43/43×3、verify-import-route 15/15×3（溯源 94/94 无越界无重复无跨品牌）、audit 50/50、verify-prod 10/10、e2e 39/39、DB 残留 0、死链无新增。
