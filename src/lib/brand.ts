/**
 * 租户品牌配置（多租户产品化 2026-11-27）
 *
 * 通过环境变量注入，避免为每个客户改代码：
 *   NEXT_PUBLIC_BRAND_NAME       公司/品牌名（登录页、页头、版权）
 *   NEXT_PUBLIC_SYSTEM_NAME      系统名（默认「项目管理系统」）
 *   NEXT_PUBLIC_BRAND_LOGO       品牌 Logo 路径（public 下，如 /brand/logo.png）
 *
 * NEXT_PUBLIC_* 在构建期内联 → 每个租户构建一次即可带上自己的品牌。
 */

export const BRAND = {
  company:
    process.env.NEXT_PUBLIC_BRAND_NAME?.trim() || '上海镒洋流体技术有限公司',
  system: process.env.NEXT_PUBLIC_SYSTEM_NAME?.trim() || '项目管理系统',
  logo: process.env.NEXT_PUBLIC_BRAND_LOGO?.trim() || '/logo-icon.png',
  /** 「品牌 · 系统」组合标题 */
  title:
    `${process.env.NEXT_PUBLIC_BRAND_NAME?.trim() || '上海镒洋流体技术有限公司'} · ${process.env.NEXT_PUBLIC_SYSTEM_NAME?.trim() || '项目管理系统'}`,
} as const
