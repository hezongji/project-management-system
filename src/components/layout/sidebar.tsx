"use client";

/**
 * 新侧边栏布局（P0-3 → v2 重构 2026-11-29）—— 依据《开发文档-项目管理系统重构》§8.1、附录 A
 *
 * 视频号《同样是侧边栏为什么差这么多》六项高级交互升级：
 *  ① 滑动指示器 —— 选中态滑块随路由切换平滑滑动（useLayoutEffect 测量 + ResizeObserver）
 *  ② 折叠式侧边栏 —— 宽度过渡动画（width transition + --sb-w CSS 变量联动主内容区）
 *  ③ 手风琴菜单 —— 分组展开/收起高度动画（grid-template-rows 0fr/1fr）
 *  ④ 浮出式菜单 —— 折叠态 hover 分组磁贴浮出导航面板（fixed 定位 + 悬停延迟关闭）
 *  ⑤ 拖拽调整宽度 —— 侧边栏右缘拖拽 220-340px，双击复位，localStorage 持久化
 *  ⑥ 拖拽排序 + 右键菜单 —— 分组内拖拽排序；右键：重命名/上移/下移/恢复默认名/重置排序
 * 视觉升级：分组色相图标磁贴（高级版风格，深浅色主题各配一档）
 * 保持不变：七组导航定义、页面权限 V2 过滤、角标（IM 未读）、主题切换、移动端 Sheet、下载入口
 * 持久化 key：pm-sidebar-collapsed（原）/ pm-sidebar-width / pm-sidebar-order / pm-sidebar-names
 */

import { isDesktopApp } from "@/lib/pm-desktop";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { api } from "@/services/api-instance";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuthStore } from "@/store/auth";
import { useLogout } from "@/hooks/use-logout";
import { useAppStore } from "@/store/app";
import { useChatStore } from "@/store/chat";
import { NotificationBell } from "@/components/layout/notification-bell";
import { Sheet } from "@/components/ui/sheet";
import {
  LayoutDashboard,
  FolderKanban,
  CheckSquare,
  Workflow,
  Network,
  FolderOpen,
  ShoppingCart,
  MessageSquare,
  Smartphone,
  Settings,
  Search,
  Menu,
  X,
  LogOut,
  User as UserIcon,
  Palette,
  Minus,
  Maximize2,
  Minimize2,
  Building2,
  Briefcase,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  HelpCircle,
  Compass,
  GripVertical,
  ArrowUp,
  ArrowDown,
  Pencil,
  RotateCcw,
} from "lucide-react";
import { useTheme } from "next-themes";

// ───────────────────────────── 导航定义（§8.1） ─────────────────────────────

interface NavItem {
  name: string;
  href: string;
  icon: typeof FolderKanban;
  badge?: "unread" | "todo"; // 角标来源（占位，后续阶段接真实数据）
  exact?: boolean; // 精确匹配（不匹配子路径，用于父级入口）
  pageKey?: string; // 权限 V2：页面权限 key（为空 = 不参与页面权限控制）
}

/** 分组图标磁贴色相（v2 视觉升级） */
type GroupHue = "blue" | "amber" | "teal" | "violet" | "rose" | "slate";

interface NavGroup {
  label: string | null; // null = 无分组标题的独立入口（工作台）
  items: NavItem[];
  adminOnly?: boolean;
  hue?: GroupHue; // 图标磁贴色相（默认 slate）
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: null,
    hue: "blue",
    items: [
      {
        name: "工作台",
        href: "/",
        icon: LayoutDashboard,
        pageKey: "dashboard",
      },
    ],
  },
  {
    label: "项目",
    hue: "violet",
    items: [
      {
        name: "项目列表",
        href: "/projects",
        icon: FolderKanban,
        pageKey: "projects",
      },
      { name: "项目任务", href: "/tasks", icon: CheckSquare, pageKey: "tasks" },
      // 甘特图入口已移至工作台快捷区（2026-09-21），侧边栏不再重复展示
    ],
  },
  {
    label: "采购",
    hue: "amber",
    items: [
      {
        name: "采购订单",
        href: "/purchase",
        icon: ShoppingCart,
        pageKey: "purchase",
      },
    ],
  },
  {
    label: "文件",
    hue: "teal",
    items: [
      { name: "文件目录", href: "/files", icon: FolderOpen, pageKey: "files" },
    ],
  },
  {
    label: "IM",
    hue: "rose",
    items: [
      {
        name: "消息",
        href: "/messages",
        icon: MessageSquare,
        badge: "unread",
        pageKey: "messages",
      },
    ],
  },
  {
    label: "管理",
    adminOnly: true,
    hue: "slate",
    items: [
      {
        name: "流程模板",
        href: "/process-templates",
        icon: Workflow,
        pageKey: "process-templates",
      },
      {
        name: "组织架构",
        href: "/organization",
        icon: Network,
        exact: true,
        pageKey: "organization",
      },
      {
        name: "外部主体",
        href: "/organization/externals",
        icon: Building2,
        pageKey: "externals",
      },
      {
        name: "岗位字典",
        href: "/organization/job-titles",
        icon: Briefcase,
        pageKey: "job-titles",
      },
      {
        name: "系统管理",
        href: "/settings",
        icon: Settings,
        pageKey: "settings",
      },
    ],
  },
  {
    label: null,
    hue: "slate",
    items: [
      { name: "向导中心", href: "/wizards", icon: Compass }, // 无 pageKey：不参与页面权限控制，全员可见
      { name: "帮助中心", href: "/help", icon: HelpCircle }, // 无 pageKey：不参与页面权限控制，全员可见
    ],
  },
];

/** 图标磁贴配色：类名全字面量书写（Tailwind JIT 扫描 src/** 可静态收集） */
const HUE_TILE: Record<GroupHue, string> = {
  blue: "bg-blue-600/10 text-blue-600 dark:bg-blue-400/15 dark:text-blue-400",
  amber:
    "bg-amber-600/10 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400",
  teal: "bg-teal-600/10 text-teal-600 dark:bg-teal-400/15 dark:text-teal-400",
  violet:
    "bg-violet-600/10 text-violet-600 dark:bg-violet-400/15 dark:text-violet-400",
  rose: "bg-rose-600/10 text-rose-600 dark:bg-rose-400/15 dark:text-rose-400",
  slate:
    "bg-slate-600/10 text-slate-600 dark:bg-slate-400/15 dark:text-slate-400",
};
const HUE_SOLID: Record<GroupHue, string> = {
  blue: "bg-blue-600 text-white dark:bg-blue-500",
  amber: "bg-amber-600 text-white dark:bg-amber-500",
  teal: "bg-teal-600 text-white dark:bg-teal-500",
  violet: "bg-violet-600 text-white dark:bg-violet-500",
  rose: "bg-rose-600 text-white dark:bg-rose-500",
  slate: "bg-slate-600 text-white dark:bg-slate-500",
};

/** 旧路由 → 新路由 301 重定向映射（配置在 next.config.js，此处仅作对照文档） */
export const LEGACY_REDIRECTS: { from: string; to: string; note: string }[] = [
  { from: "/dashboard", to: "/", note: "工作台迁移到根路由 (main)/page.tsx" },
  {
    from: "/teams",
    to: "/organization",
    note: "团队页由组织架构内部树替代（P0-4）",
  },
  { from: "/org", to: "/organization", note: "P0-4 占位路由转正" },
  { from: "/gantt", to: "/views/gantt", note: "甘特图归入视图组" },
  { from: "/debug", to: "/", note: "调试页删除（附录 A）" },
];

// ───────────────────── v2 侧边栏：常量与工具（2026-11-29） ─────────────────────

const SB_COLLAPSED_W = 64; // 折叠态宽度（原 w-16）
const SB_MIN_W = 220;
const SB_MAX_W = 340;
const SB_DEFAULT_W = 256; // 原 w-60
const LS_WIDTH = "pm-sidebar-width";
const LS_ORDER = "pm-sidebar-order"; // Record<groupKey, href[]>
const LS_NAMES = "pm-sidebar-names"; // Record<href, displayName>

const clampWidth = (w: number) =>
  Math.min(SB_MAX_W, Math.max(SB_MIN_W, Math.round(w)));

function readLs<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLs(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

/** groupKey 与旧版一致：有 label 用 label，无 label 用 NAV_GROUPS 原始下标（跨角色稳定，供排序持久化） */
const groupKeyOf = (label: string | null, gi: number) => label ?? `top-${gi}`;

interface ResolvedGroup extends NavGroup {
  groupKey: string;
}

/** 应用用户排序：只保留当前可见项（权限过滤后），未知 href 追加在末尾 */
function applyOrder(
  group: ResolvedGroup,
  order: Record<string, string[]>,
): ResolvedGroup {
  const stored = order[group.groupKey];
  if (!stored || !Array.isArray(stored)) return group;
  const byHref = new Map(group.items.map((i) => [i.href, i]));
  const items: NavItem[] = [];
  for (const href of stored) {
    const item = byHref.get(href);
    if (item) {
      items.push(item);
      byHref.delete(href);
    }
  }
  for (const item of group.items) {
    if (byHref.has(item.href)) items.push(item);
  }
  return { ...group, items };
}

// ───────────────────────────── v2 通用小组件 ─────────────────────────────

/** 分组图标磁贴（高级版视觉核心）：激活态实色，平时淡色 */
function IconTile({
  icon: Icon,
  hue = "slate",
  solid,
  size = "sm",
}: {
  icon: NavItem["icon"];
  hue?: GroupHue;
  solid?: boolean;
  size?: "sm" | "md";
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-[7px] transition-colors duration-150",
        size === "sm" ? "h-6 w-6" : "h-9 w-9 rounded-lg",
        solid ? HUE_SOLID[hue] : HUE_TILE[hue],
      )}
    >
      <Icon className={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} />
    </span>
  );
}

/** 浮出式菜单面板（折叠态 hover）：fixed 定位不裁剪，带轻量入场动画 */
function FlyoutPanel({
  open,
  anchorRect,
  onClose,
  label,
  children,
}: {
  open: boolean;
  anchorRect: DOMRect | null;
  onClose: () => void;
  label: string;
  children: React.ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchorRect) {
      setPos(null);
      return;
    }
    const el = contentRef.current;
    const w = el?.offsetWidth ?? 200;
    const h = el?.offsetHeight ?? 220;
    const flip = anchorRect.right + 10 + w > window.innerWidth - 8;
    const left = flip ? anchorRect.left - w - 10 : anchorRect.right + 10;
    const top = Math.min(
      Math.max(anchorRect.top - 4, 8),
      Math.max(8, window.innerHeight - h - 8),
    );
    setPos({ left, top });
  }, [open, anchorRect]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
    };
  }, [open, onClose]);

  if (!open || !pos) return null;
  return (
    <div
      ref={contentRef}
      role="menu"
      aria-label={label}
      className="sb-flyout-in fixed z-[70] min-w-[200px] max-w-[260px] rounded-lg border bg-popover p-1.5 shadow-lg"
      style={pos}
      onClick={onClose}
    >
      <p className="mb-1 px-2 pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      {children}
    </div>
  );
}

// ───────────────────────────── v2 导航列表 ─────────────────────────────

interface NavListProps {
  mobile: boolean;
  sbCollapsed: boolean;
  groups: ResolvedGroup[]; // 已按权限过滤
  collapsedGroups: Record<string, boolean>;
  toggleGroup: (groupKey: string) => void;
  unreadTotal: number;
  order: Record<string, string[]>;
  names: Record<string, string>;
  onReorder: (groupKey: string, hrefs: string[]) => void;
  onRename: (href: string, value: string | null) => void;
  onResetGroup: (groupKey: string) => void;
  onNavigate: () => void; // 移动端导航后收起抽屉
}

export function NavList({
  mobile,
  sbCollapsed,
  groups,
  collapsedGroups,
  toggleGroup,
  unreadTotal,
  order,
  names,
  onReorder,
  onRename,
  onResetGroup,
  onNavigate,
}: NavListProps) {
  const pathname = usePathname();

  const isActive = useCallback(
    (href: string, exact = false) =>
      href === "/"
        ? pathname === "/"
        : exact
          ? pathname === href
          : pathname === href || pathname.startsWith(href + "/"),
    [pathname],
  );

  const badgeCountOf = useCallback(
    (item: NavItem) => (item.badge === "unread" ? unreadTotal : 0),
    [unreadTotal],
  );

  // 应用用户排序（useMemo 依赖序列化串，避免对象引用抖动导致全量重算）
  const orderKey = JSON.stringify(order);
  const resolvedGroups = useMemo(() => {
    let parsed: Record<string, string[]> = {};
    try {
      const raw: unknown = JSON.parse(orderKey);
      if (raw && typeof raw === "object") parsed = raw as Record<string, string[]>;
    } catch {
      parsed = {};
    }
    return groups.map((g) => applyOrder(g, parsed));
  }, [groups, orderKey]);

  // ── ① 滑动指示器 ──
  const navRef = useRef<HTMLElement>(null);
  const [indicator, setIndicator] = useState<{
    top: number;
    height: number;
    visible: boolean;
  } | null>(null);
  const [indReady, setIndReady] = useState(false); // 首次渲染不播动画（防挂载闪烁）

  useEffect(() => {
    const id = requestAnimationFrame(() =>
      requestAnimationFrame(() => setIndReady(true)),
    );
    return () => cancelAnimationFrame(id);
  }, []);

  const measureIndicator = useCallback(() => {
    const nav = navRef.current;
    if (!nav || sbCollapsed || mobile) {
      setIndicator((prev) =>
        prev && prev.visible ? { ...prev, visible: false } : prev,
      );
      return;
    }
    const active = nav.querySelector<HTMLElement>('[data-nav-active="true"]');
    if (!active) {
      setIndicator((prev) =>
        prev && prev.visible ? { ...prev, visible: false } : prev,
      );
      return;
    }
    const top = active.offsetTop;
    const height = active.offsetHeight;
    setIndicator((prev) =>
      prev && prev.top === top && prev.height === height && prev.visible
        ? prev
        : { top, height, visible: true },
    );
  }, [mobile, sbCollapsed]);

  useLayoutEffect(() => {
    measureIndicator();
  }); // 每次渲染后测量（路由/折叠/宽度/排序变化都经渲染）

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const ro = new ResizeObserver(() => measureIndicator());
    ro.observe(nav);
    if (document.fonts?.ready) void document.fonts.ready.then(measureIndicator);
    return () => ro.disconnect();
  }, [measureIndicator]);

  // ── ⑥ 拖拽排序状态 ──
  const [armed, setArmed] = useState<string | null>(null); // 按下手柄才允许拖拽
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{
    groupKey: string;
    href: string;
    before: boolean;
  } | null>(null);
  const dragFrom = useRef<{ groupKey: string; href: string } | null>(null);

  const armDrag = useCallback((href: string) => {
    return (e: React.MouseEvent) => {
      e.preventDefault();
      setArmed(href);
      const disarm = () => setArmed(null);
      window.addEventListener("mouseup", disarm, { once: true });
    };
  }, []);

  const handleDragStart = useCallback(
    (e: React.DragEvent, groupKey: string, href: string) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", href);
      dragFrom.current = { groupKey, href };
      setDragging(href);
    },
    [],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent, groupKey: string, href: string) => {
      if (!dragFrom.current) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const rect = e.currentTarget.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      setDropAt((prev) =>
        prev &&
        prev.groupKey === groupKey &&
        prev.href === href &&
        prev.before === before
          ? prev
          : { groupKey, href, before },
      );
    },
    [],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent, groupKey: string, href: string, items: NavItem[]) => {
      e.preventDefault();
      const from = dragFrom.current;
      const before = dropAt?.href === href ? dropAt.before : true;
      dragFrom.current = null;
      setDragging(null);
      setDropAt(null);
      setArmed(null);
      if (!from || from.groupKey !== groupKey || from.href === href) return;
      const hrefs = items.map((i) => i.href);
      const fromIdx = hrefs.indexOf(from.href);
      if (fromIdx < 0) return;
      hrefs.splice(fromIdx, 1);
      const toIdx = hrefs.indexOf(href);
      if (toIdx < 0) return;
      hrefs.splice(before ? toIdx : toIdx + 1, 0, from.href);
      onReorder(groupKey, hrefs);
    },
    [dropAt, onReorder],
  );

  const handleDragEnd = useCallback(() => {
    dragFrom.current = null;
    setDragging(null);
    setDropAt(null);
    setArmed(null);
  }, []);

  const moveItem = useCallback(
    (groupKey: string, href: string, dir: -1 | 1) => {
      const group = resolvedGroups.find((g) => g.groupKey === groupKey);
      if (!group) return;
      const hrefs = group.items.map((i) => i.href);
      const idx = hrefs.indexOf(href);
      const to = idx + dir;
      if (idx < 0 || to < 0 || to >= hrefs.length) return;
      [hrefs[idx], hrefs[to]] = [hrefs[to], hrefs[idx]];
      onReorder(groupKey, hrefs);
    },
    [resolvedGroups, onReorder],
  );

  // ── ⑥ 右键菜单 ──
  const [ctx, setCtx] = useState<{
    x: number;
    y: number;
    groupKey: string;
    href: string;
  } | null>(null);

  // ── 行内重命名 ──
  const [renaming, setRenaming] = useState<string | null>(null);
  const commitRename = useCallback(
    (href: string, item: NavItem) => {
      const input = document.getElementById(
        `sb-rename-${href}`,
      ) as HTMLInputElement | null;
      const value = input?.value.trim() ?? "";
      onRename(href, !value || value === item.name ? null : value);
      setRenaming(null);
    },
    [onRename],
  );

  // ── ④ 折叠态浮出菜单 ──
  const [flyout, setFlyout] = useState<{
    key: string;
    rect: DOMRect;
  } | null>(null);
  const flyoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openFlyout = useCallback((key: string, el: HTMLElement) => {
    if (flyoutTimer.current) clearTimeout(flyoutTimer.current);
    setFlyout({ key, rect: el.getBoundingClientRect() });
  }, []);
  const scheduleFlyoutClose = useCallback(() => {
    if (flyoutTimer.current) clearTimeout(flyoutTimer.current);
    flyoutTimer.current = setTimeout(() => setFlyout(null), 140);
  }, []);
  const cancelFlyoutClose = useCallback(() => {
    if (flyoutTimer.current) clearTimeout(flyoutTimer.current);
  }, []);
  useEffect(
    () => () => {
      if (flyoutTimer.current) clearTimeout(flyoutTimer.current);
    },
    [],
  );

  // 路由/滚动变化时收起浮层（右键菜单、浮出面板位置会失效）
  useEffect(() => {
    setCtx(null);
    setFlyout(null);
    setRenaming(null);
  }, [pathname]);

  // 右键菜单全局关闭
  useEffect(() => {
    if (!ctx) return;
    const close = () => setCtx(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close, { capture: true });
    window.addEventListener("scroll", close, { capture: true });
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close, { capture: true });
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("keydown", onKey);
    };
  }, [ctx]);

  // ══ 折叠态：分组磁贴 + 浮出面板 ══
  if (sbCollapsed) {
    return (
      <nav
        ref={navRef}
        aria-label="主导航（折叠）"
        className="flex-1 space-y-1.5 overflow-y-auto px-2 py-4"
      >
        {resolvedGroups.map((group) => {
          const anyActive = group.items.some((i) =>
            isActive(i.href, i.exact),
          );
          const rep =
            group.items.find((i) => isActive(i.href, i.exact)) ??
            group.items[0];
          const badgeSum = group.items.reduce(
            (sum, i) => sum + badgeCountOf(i),
            0,
          );
          const label = group.label ?? rep.name;
          return (
            <div key={group.groupKey} className="relative px-1">
              <Link
                href={rep.href}
                title={label}
                aria-label={label}
                data-nav-active={anyActive}
                className={cn(
                  "mx-auto flex h-10 w-10 items-center justify-center rounded-lg transition-colors",
                  anyActive && "bg-primary/10",
                )}
                onMouseEnter={(e) => openFlyout(group.groupKey, e.currentTarget)}
                onMouseLeave={scheduleFlyoutClose}
                onClick={onNavigate}
              >
                <IconTile
                  icon={rep.icon}
                  hue={group.hue}
                  solid={anyActive}
                  size="md"
                />
                {badgeSum > 0 && (
                  <Badge className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] leading-none group-hover:scale-105">
                    {badgeSum > 99 ? "99+" : badgeSum}
                  </Badge>
                )}
              </Link>
              <FlyoutPanel
                open={flyout?.key === group.groupKey}
                anchorRect={flyout?.key === group.groupKey ? flyout.rect : null}
                onClose={() => setFlyout(null)}
                label={label}
              >
                <div onMouseEnter={cancelFlyoutClose} onMouseLeave={scheduleFlyoutClose}>
                  {group.items.map((item) => {
                    const active = isActive(item.href, item.exact);
                    const count = badgeCountOf(item);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={onNavigate}
                        className={cn(
                          "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                          active
                            ? "bg-primary/10 font-semibold text-primary"
                            : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                      >
                        <IconTile icon={item.icon} hue={group.hue} solid={active} />
                        <span className="min-w-0 flex-1 truncate">
                          {names[item.href] ?? item.name}
                        </span>
                        {count > 0 && (
                          <Badge className="h-5 min-w-[20px] rounded-full px-1 text-[10px] leading-none">
                            {count > 99 ? "99+" : count}
                          </Badge>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </FlyoutPanel>
            </div>
          );
        })}
      </nav>
    );
  }

  // ══ 展开态（桌面全宽 / 移动端抽屉）：滑动指示器 + 手风琴 + 拖拽排序 ══
  const ctxItem = ctx
    ? resolvedGroups
        .find((g) => g.groupKey === ctx.groupKey)
        ?.items.find((i) => i.href === ctx.href)
    : null;

  return (
    <nav
      ref={navRef}
      aria-label="主导航"
      className="relative flex-1 space-y-4 overflow-y-auto px-3 py-4"
    >
      {/* ① 滑动指示器：随激活项平滑滑动 */}
      {indicator?.visible && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute left-0 z-10 w-[3px] rounded-full bg-primary",
            !indReady && "transition-none",
            indReady &&
              "transition-[top,height] duration-300 ease-[cubic-bezier(.22,1,.36,1)]",
          )}
          style={{ top: indicator.top, height: indicator.height }}
        />
      )}

      {resolvedGroups.map((group) => {
        const collapsed = collapsedGroups[group.groupKey];
        return (
          <div key={group.groupKey}>
            {/* ③ 手风琴分组头（移动端不可折叠，与原版一致） */}
            {group.label && (
              <button
                type="button"
                onClick={() => !mobile && toggleGroup(group.groupKey)}
                className="mb-1 flex w-full items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
              >
                {group.label}
                {!mobile && (
                  <ChevronDown
                    className={cn(
                      "h-4 w-4 text-muted-foreground transition-transform",
                      collapsed && "-rotate-90",
                    )}
                  />
                )}
              </button>
            )}
            {/* ③ 手风琴高度动画：grid-template-rows 0fr/1fr */}
            <div
              className="grid transition-[grid-template-rows] duration-200 ease-out"
              style={{
                gridTemplateRows:
                  group.label && collapsed && !mobile ? "0fr" : "1fr",
              }}
            >
              <div className="min-h-0 overflow-hidden">
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = isActive(item.href, item.exact);
                    const count = badgeCountOf(item);
                    const displayName = names[item.href] ?? item.name;
                    const isRenaming = renaming === item.href;
                    const showDrop = dropAt?.href === item.href;
                    const rowCls = cn(
                      "group/item relative flex items-center gap-2 rounded-md py-1.5 pl-1.5 pr-1 text-sm transition-colors duration-150",
                      active
                        ? "bg-primary/10 font-semibold text-primary"
                        : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                      dragging === item.href && "opacity-50",
                    );
                    const inner = (
                      <>
                        <IconTile
                          icon={item.icon}
                          hue={group.hue}
                          solid={active}
                        />
                        {isRenaming ? (
                          <input
                            id={`sb-rename-${item.href}`}
                            autoFocus
                            defaultValue={displayName}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitRename(item.href, item);
                              if (e.key === "Escape") setRenaming(null);
                            }}
                            onBlur={() => commitRename(item.href, item)}
                            className="h-6 min-w-0 flex-1 rounded-sm border border-primary/40 bg-background px-1.5 text-sm outline-none focus:ring-1 focus:ring-primary/40"
                          />
                        ) : (
                          <span className="min-w-0 flex-1 truncate">
                            {displayName}
                          </span>
                        )}
                        {!isRenaming && count > 0 && (
                          <Badge className="h-5 min-w-[20px] shrink-0 rounded-full px-1 text-[10px] leading-none">
                            {count > 99 ? "99+" : count}
                          </Badge>
                        )}
                        {/* ⑥ 拖拽手柄：hover 显现，按住启用原生拖拽 */}
                        {!mobile && !isRenaming && (
                          <span
                            role="button"
                            aria-label={`拖拽排序：${displayName}`}
                            onMouseDown={armDrag(item.href)}
                            onClick={(e) => e.preventDefault()}
                            className="-mr-0.5 shrink-0 cursor-grab p-0.5 text-transparent transition-colors hover:text-muted-foreground group-hover/item:text-muted-foreground/60 active:cursor-grabbing"
                          >
                            <GripVertical className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {/* ⑥ 拖拽落点指示线 */}
                        {showDrop && (
                          <span
                            aria-hidden
                            className={cn(
                              "absolute left-2 right-2 h-0.5 rounded-full bg-primary",
                              dropAt?.before ? "top-0" : "bottom-0",
                            )}
                          />
                        )}
                      </>
                    );
                    return (
                      <div
                        key={item.href}
                        // ⑥ 拖拽排序：按下手柄后启用原生 HTML5 DnD
                        draggable={!mobile && armed === item.href}
                        onDragStart={(e) =>
                          handleDragStart(e, group.groupKey, item.href)
                        }
                        onDragOver={(e) =>
                          handleDragOver(e, group.groupKey, item.href)
                        }
                        onDrop={(e) =>
                          handleDrop(e, group.groupKey, item.href, group.items)
                        }
                        onDragEnd={handleDragEnd}
                        onContextMenu={
                          mobile
                            ? undefined
                            : (e) => {
                                e.preventDefault();
                                setCtx({
                                  x: e.clientX,
                                  y: e.clientY,
                                  groupKey: group.groupKey,
                                  href: item.href,
                                });
                              }
                        }
                      >
                        {isRenaming ? (
                          <div className={rowCls} data-nav-active={active}>
                            {inner}
                          </div>
                        ) : (
                          <Link
                            href={item.href}
                            data-nav-active={active}
                            className={rowCls}
                            title={displayName}
                            onClick={() => {
                              onNavigate();
                            }}
                          >
                            {inner}
                          </Link>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {/* ⑥ 右键菜单：重命名 / 上移 / 下移 / 恢复默认名 / 重置排序 */}
      {ctx && ctxItem && (
        <div
          role="menu"
          className="sb-flyout-in fixed z-[80] min-w-[150px] rounded-lg border bg-popover p-1 shadow-lg"
          style={{
            left: Math.min(ctx.x, window.innerWidth - 160),
            top: Math.min(ctx.y, window.innerHeight - 190),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent"
            onClick={() => {
              setRenaming(ctx.href);
              setCtx(null);
            }}
          >
            <Pencil className="h-3.5 w-3.5" /> 重命名
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
            disabled={group_items_first(ctx.groupKey, ctx.href, resolvedGroups)}
            onClick={() => {
              moveItem(ctx.groupKey, ctx.href, -1);
              setCtx(null);
            }}
          >
            <ArrowUp className="h-3.5 w-3.5" /> 上移
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
            disabled={group_items_last(ctx.groupKey, ctx.href, resolvedGroups)}
            onClick={() => {
              moveItem(ctx.groupKey, ctx.href, 1);
              setCtx(null);
            }}
          >
            <ArrowDown className="h-3.5 w-3.5" /> 下移
          </button>
          <div className="my-1 border-t" />
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
            disabled={names[ctx.href] === undefined}
            onClick={() => {
              onRename(ctx.href, null);
              setCtx(null);
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" /> 恢复默认名称
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent disabled:opacity-40"
            disabled={order[ctx.groupKey] === undefined}
            onClick={() => {
              onResetGroup(ctx.groupKey);
              setCtx(null);
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" /> 重置该组排序
          </button>
        </div>
      )}
    </nav>
  );
}

/** 右键菜单辅助：是否已在组内首位/末位 */
function group_items_first(
  groupKey: string,
  href: string,
  groups: ResolvedGroup[],
) {
  const g = groups.find((x) => x.groupKey === groupKey);
  return !g || g.items[0]?.href === href;
}
function group_items_last(
  groupKey: string,
  href: string,
  groups: ResolvedGroup[],
) {
  const g = groups.find((x) => x.groupKey === groupKey);
  return !g || g.items[g.items.length - 1]?.href === href;
}

// ───────────────────────────── Sidebar ─────────────────────────────

interface SidebarProps {
  className?: string;
}

export function Sidebar({ className }: SidebarProps) {
  const { user } = useAuthStore();
  const doLogout = useLogout();
  const { sidebarOpen, setSidebarOpen, mobileMenuOpen, setMobileMenuOpen } =
    useAppStore();
  const unreadTotal = useChatStore((s) => s.unreadTotal);
  const { theme, setTheme } = useTheme();

  // 分组折叠持久化（2026-08-22 UIUX P2 修复：localStorage 记忆用户偏好）
  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >(() => readLs("pm-sidebar-collapsed", {}));
  const toggleGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((s) => {
      const next = { ...s, [groupKey]: !s[groupKey] };
      writeLs("pm-sidebar-collapsed", next);
      return next;
    });
  }, []);

  // ── v2 偏好：宽度 / 排序 / 自定义名称（SSR 首帧用默认值，挂载后水合） ──
  const [width, setWidth] = useState(SB_DEFAULT_W);
  const widthRef = useRef(SB_DEFAULT_W);
  const [order, setOrder] = useState<Record<string, string[]>>({});
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(LS_WIDTH));
      if (Number.isFinite(saved) && saved >= SB_MIN_W && saved <= SB_MAX_W) {
        setWidth(saved);
        widthRef.current = saved;
      }
    } catch {
      /* ignore */
    }
    setOrder(readLs(LS_ORDER, {}));
    setNames(readLs(LS_NAMES, {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistWidth = useCallback((w: number) => {
    widthRef.current = w;
    setWidth(w);
    try {
      localStorage.setItem(LS_WIDTH, String(w));
    } catch {
      /* ignore */
    }
  }, []);

  const handleReorder = useCallback((groupKey: string, hrefs: string[]) => {
    setOrder((prev) => {
      const next = { ...prev, [groupKey]: hrefs };
      writeLs(LS_ORDER, next);
      return next;
    });
  }, []);

  const handleRename = useCallback((href: string, value: string | null) => {
    setNames((prev) => {
      const next = { ...prev };
      if (value) next[href] = value;
      else delete next[href];
      writeLs(LS_NAMES, next);
      return next;
    });
  }, []);

  const handleResetGroup = useCallback((groupKey: string) => {
    setOrder((prev) => {
      const next = { ...prev };
      delete next[groupKey];
      writeLs(LS_ORDER, next);
      return next;
    });
  }, []);

  // ② 折叠/宽度联动主内容区：--sb-w CSS 变量（dashboard-layout 消费）
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--sb-w",
      `${sidebarOpen ? width : SB_COLLAPSED_W}px`,
    );
  }, [sidebarOpen, width]);

  const isAdmin = user?.role === "ADMIN";
  const pages = user?.pages;

  const visibleGroups = useMemo<ResolvedGroup[]>(
    () =>
      NAV_GROUPS.map((group, gi) => ({
        ...group,
        groupKey: groupKeyOf(group.label, gi),
        items: group.items.filter(
          (item) =>
            !item.pageKey || !pages || pages.includes(item.pageKey) || isAdmin,
        ),
      }))
        .filter((group) => !group.adminOnly || isAdmin)
        .filter((group) => group.items.length > 0),
    [isAdmin, pages],
  );

  const handleLogout = () => {
    // 20260908 生产审计修复 P1-3：先调服务端 /api/auth/logout 吊销令牌，再清本地
    void doLogout();
  };

  // ⑤ 拖拽调整宽度（右缘手柄，pointer capture；双击复位）
  const [resizing, setResizing] = useState(false);
  const resizeRef = useRef<HTMLDivElement>(null);
  const resizeState = useRef<{ startX: number; startW: number } | null>(null);

  const onResizeStart = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      resizeRef.current?.setPointerCapture(e.pointerId);
      resizeState.current = { startX: e.clientX, startW: widthRef.current };
      setResizing(true);
      document.body.classList.add("sb-resizing");
    },
    [],
  );
  const onResizeMove = useCallback((e: React.PointerEvent) => {
    const st = resizeState.current;
    if (!st) return;
    const w = clampWidth(st.startW + e.clientX - st.startX);
    widthRef.current = w;
    setWidth(w);
  }, []);
  const onResizeEnd = useCallback(() => {
    if (!resizeState.current) return;
    resizeState.current = null;
    setResizing(false);
    document.body.classList.remove("sb-resizing");
    try {
      localStorage.setItem(LS_WIDTH, String(widthRef.current));
    } catch {
      /* ignore */
    }
  }, []);

  const navList = (mobile: boolean, sbCollapsed: boolean) => (
    <NavList
      mobile={mobile}
      sbCollapsed={sbCollapsed}
      groups={visibleGroups}
      collapsedGroups={collapsedGroups}
      toggleGroup={toggleGroup}
      unreadTotal={unreadTotal}
      order={order}
      names={names}
      onReorder={handleReorder}
      onRename={handleRename}
      onResetGroup={handleResetGroup}
      onNavigate={() => mobile && setMobileMenuOpen(false)}
    />
  );

  const sidebarInner = (mobile: boolean, sbCollapsed: boolean) => (
    <>
      <div className="flex h-16 items-center gap-2 border-b px-4">
        <div className="btn-gradient flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-primary-foreground">
          <Building2 className="h-4 w-4" />
        </div>
        {!sbCollapsed && (
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold leading-tight">
              项目管理系统
            </p>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">
              镒洋流体
            </p>
          </div>
        )}
        {!mobile && !sbCollapsed && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => setSidebarOpen(false)}
            title="收起侧边栏"
          >
            <ChevronsLeft className="h-5 w-5" />
          </Button>
        )}
        {!mobile && sbCollapsed && (
          <Button
            variant="ghost"
            size="sm"
            className="mx-auto shrink-0"
            onClick={() => setSidebarOpen(true)}
            title="展开侧边栏"
          >
            <ChevronsRight className="h-5 w-5" />
          </Button>
        )}
        {mobile && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => setMobileMenuOpen(false)}
          >
            <X className="h-5 w-5" />
          </Button>
        )}
      </div>
      {navList(mobile, sbCollapsed)}
      {/* 手机聊天 App 下载入口（2026-08-29 W4）—— 弱化样式：不再与导航选中态竞争（9-07 UIUX 审查修复） */}
      <Link
        href="/download"
        onClick={() => mobile && setMobileMenuOpen(false)}
        title="手机 App 下载（PM 项目管理 + PM 聊天）"
        className={cn(
          "mx-3 mb-1 mt-auto flex items-center rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          sbCollapsed && "justify-center px-0",
        )}
      >
        <Smartphone
          className={cn(
            "h-[18px] w-[18px] shrink-0 text-primary/70",
            !sbCollapsed && "mr-3",
          )}
        />
        {!sbCollapsed && "手机 App 下载"}
      </Link>
      <div className="border-t p-3">
        <div
          className={cn(
            "flex items-center",
            sbCollapsed ? "flex-col gap-1" : "justify-between",
          )}
        >
          <Select value={theme || "light"} onValueChange={setTheme}>
            <SelectTrigger
              title="切换主题"
              className={cn(
                "h-8 border-0 bg-transparent text-muted-foreground hover:text-foreground focus:ring-0",
                sbCollapsed
                  ? "w-8 justify-center px-0"
                  : "w-auto gap-1.5 px-1.5",
              )}
            >
              <Palette className="h-4 w-4 shrink-0" />
              {!sbCollapsed && <SelectValue />}
            </SelectTrigger>
            <SelectContent>
              {/* 主题预览色点：展示各主题品牌色（跨主题静态色，非当前主题变量） */}
              <SelectItem value="light">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#5E6AD2" }}
                />
                浅色
              </SelectItem>
              <SelectItem value="macos">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#007AFF" }}
                />
                macOS
              </SelectItem>
              <SelectItem value="macos-dark">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#1B1B1F" }}
                />
                macOS 深色
              </SelectItem>
              <SelectItem value="warm">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#E0662D" }}
                />
                暖阳
              </SelectItem>
              <SelectItem value="mist">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#2E7CD6" }}
                />
                晴蓝
              </SelectItem>
              <SelectItem value="mint">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#1E9A74" }}
                />
                薄荷
              </SelectItem>
              <SelectItem value="dark">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#16171C" }}
                />
                深色
              </SelectItem>
              <SelectItem value="dusk">
                <span
                  className="mr-2 inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/10"
                  style={{ background: "#E7A52C" }}
                />
                柔夜
              </SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleLogout}
            title="退出登录"
            className={cn(sbCollapsed && "w-full")}
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </>
  );

  return (
    <>
      {/* Mobile sidebar */}
      <div
        className={cn(
          "fixed inset-0 z-50 lg:hidden",
          mobileMenuOpen ? "block" : "hidden",
        )}
      >
        <div
          className="fixed inset-0 bg-gray-600 bg-opacity-75"
          onClick={() => setMobileMenuOpen(false)}
        />
        <div className="fixed inset-y-0 left-0 flex w-[85%] max-w-xs flex-col bg-[hsl(var(--sidebar))] shadow-xl">
          {sidebarInner(true, false)}
        </div>
      </div>

      {/* Desktop sidebar —— ② 宽度过渡动画 + ⑤ 拖拽调宽 */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 hidden flex-col border-r bg-[hsl(var(--sidebar))] transition-[width] duration-200 ease-out lg:flex",
          resizing && "!transition-none",
          className,
        )}
        style={{ width: sidebarOpen ? width : SB_COLLAPSED_W }}
      >
        {sidebarInner(false, !sidebarOpen)}
        {sidebarOpen && (
          <div
            ref={resizeRef}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整侧边栏宽度（拖拽，双击复位）"
            title="拖拽调整宽度 · 双击复位"
            onPointerDown={onResizeStart}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeEnd}
            onPointerCancel={onResizeEnd}
            onDoubleClick={() => persistWidth(SB_DEFAULT_W)}
            className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize transition-colors hover:bg-primary/20"
          />
        )}
      </aside>
    </>
  );
}

// ───────────────────────────── Header（§8.1 顶栏） ─────────────────────────────

interface HeaderProps {
  className?: string;
}

/** /api/search 分组结果（P2-2） */
interface SearchResults {
  projects: { id: string; code: string; name: string; isArchived?: boolean }[];
  tasks: {
    id: string;
    title: string;
    projectId: string;
    project?: { code: string };
  }[];
  users: {
    id: string;
    name: string | null;
    email: string;
    avatar?: string | null;
  }[];
}

export function Header({ className }: HeaderProps) {
  // 桌面壳内隐藏 Web 自绘窗口按钮（壳有原生标题栏，双套按钮冲突；owner 2026-09-25 指示）
  const [inDesktopShell, setInDesktopShell] = useState(false);
  useEffect(() => {
    setInDesktopShell(isDesktopApp());
  }, []);
  const { setMobileMenuOpen } = useAppStore();
  const { user } = useAuthStore();
  const router = useRouter();
  const doLogout = useLogout();

  // 窗口控制（类桌面应用）：全屏状态 + 最小化/最大化/关闭
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const minimizeWindow = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  const toggleMaximize = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  };
  const closeApp = () => {
    // 20260908 生产审计修复 P1-3：关闭窗口=退出登录，同样吊销服务端令牌
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    void doLogout();
  };

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  // 移动端全屏搜索（2026-08-22 UIUX P1 修复）
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const mobileBoxRef = useRef<HTMLDivElement>(null);

  // 移动端搜索面板打开时自动聚焦
  useEffect(() => {
    if (mobileSearchOpen) {
      const t = setTimeout(() => {
        document
          .querySelector<HTMLInputElement>("#mobile-search-input")
          ?.focus();
      }, 100);
      return () => clearTimeout(t);
    }
  }, [mobileSearchOpen]);

  // 防抖 300ms 调 /api/search（§P2-2）
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      setOpen(false);
      setLoading(false);
      return;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.get("/search", { params: { q } });
        setResults((res.data?.data as SearchResults) ?? null);
        setOpen(true);
      } catch {
        setResults(null);
      } finally {
        setLoading(false);
      }
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

  // ⌘K / Ctrl+K 快捷聚焦全局搜索（command palette 习惯）
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKeydown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    document.addEventListener("keydown", onKeydown);
    return () => document.removeEventListener("keydown", onKeydown);
  }, []);

  // 点击输入框外关闭下拉
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    setResults(null);
    router.push(href);
  };

  const hasResults =
    !!results &&
    (results.projects.length > 0 ||
      results.tasks.length > 0 ||
      results.users.length > 0);

  return (
    <header
      className={cn(
        "sticky top-0 z-30 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60",
        className,
      )}
    >
      <div className="flex h-16 items-center gap-4 px-4 lg:px-6">
        <Button
          variant="ghost"
          size="sm"
          className="lg:hidden"
          onClick={() => setMobileMenuOpen(true)}
        >
          <Menu className="h-5 w-5" />
        </Button>

        {/* 移动端搜索按钮（2026-08-22 UIUX P1 修复） */}
        <Button
          variant="ghost"
          size="sm"
          className="sm:hidden"
          onClick={() => setMobileSearchOpen(true)}
          aria-label="搜索"
        >
          <Search className="h-5 w-5" />
        </Button>

        {/* 全局搜索（项目/任务/成员，P2-2）—— command palette 风格 + ⌘K */}
        <div ref={boxRef} className="relative hidden flex-1 lg:block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/70" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索项目、任务、成员…"
            aria-label="全局搜索"
            className="h-9 w-full max-w-md rounded-md border border-input bg-secondary/40 pl-10 pr-14 text-sm ring-offset-background transition-colors placeholder:text-muted-foreground/80 hover:bg-secondary/70 focus-visible:bg-background focus-visible:outline-none focus-visible:border-primary/50 focus-visible:shadow-[0_0_0_3px_hsl(var(--primary)/0.15)]"
          />
          <span className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 items-center gap-1 lg:flex">
            <kbd className="kbd">⌘</kbd>
            <kbd className="kbd">K</kbd>
          </span>

          {open && query.trim() && (
            <div className="absolute left-0 top-10 z-50 w-full max-w-md overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-lg">
              {loading ? (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  搜索中…
                </div>
              ) : hasResults ? (
                <div className="max-h-96 overflow-y-auto py-1">
                  {results!.projects.length > 0 && (
                    <SearchGroup label="项目">
                      {results!.projects.map((p) => (
                        <SearchItem
                          key={p.id}
                          onClick={() => go(`/projects/${p.id}`)}
                        >
                          <FolderKanban className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">
                            <span className="font-mono text-xs text-primary">
                              {p.code}
                            </span>{" "}
                            {p.name}
                          </span>
                          {p.isArchived && (
                            <span className="text-xs text-muted-foreground">
                              已归档
                            </span>
                          )}
                        </SearchItem>
                      ))}
                    </SearchGroup>
                  )}
                  {results!.tasks.length > 0 && (
                    <SearchGroup label="任务">
                      {results!.tasks.map((t) => (
                        <SearchItem key={t.id} onClick={() => go("/tasks")}>
                          <CheckSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">
                            {t.title}
                            {t.project?.code && (
                              <span className="font-mono text-xs text-muted-foreground">
                                {" "}
                                · {t.project.code}
                              </span>
                            )}
                          </span>
                        </SearchItem>
                      ))}
                    </SearchGroup>
                  )}
                  {results!.users.length > 0 && (
                    <SearchGroup label="成员">
                      {results!.users.map((u) => (
                        <SearchItem
                          key={u.id}
                          onClick={() => go("/organization")}
                        >
                          <UserIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">
                            {u.name || u.email}
                            <span className="text-xs text-muted-foreground">
                              {" "}
                              · {u.email}
                            </span>
                          </span>
                        </SearchItem>
                      ))}
                    </SearchGroup>
                  )}
                </div>
              ) : (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  未找到匹配结果
                </div>
              )}
            </div>
          )}
        </div>
        <h1 className="min-w-0 flex-1 truncate px-1 text-base font-semibold lg:hidden">
          项目管理系统
        </h1>

        <div className="flex items-center space-x-2">
          {/* 通知铃 —— P5 通知中心（§8.3） */}
          <NotificationBell />

          <div className="flex items-center space-x-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <UserIcon className="h-4 w-4" />
            </div>
            <div className="hidden md:block">
              <p className="text-sm font-medium">{user?.name || "未登录"}</p>
              <p className="text-xs text-muted-foreground">
                {user?.role || ""}
              </p>
            </div>
          </div>

          {/* 窗口控制（最小化/最大化/关闭）—— 仅桌面端，独立于账号操作；暗色系提高亮度（9-07 审查）
              桌面壳内不渲染：壳已有原生标题栏三键（避免双套按钮，2026-09-25） */}
          {!inDesktopShell && (
          <div className="hidden items-center gap-0.5 border-l pl-2 sm:flex">
            <button
              type="button"
              onClick={minimizeWindow}
              title="最小化"
              aria-label="最小化"
              className="flex h-8 w-8 items-center justify-center rounded-md text-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
            >
              <Minus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleMaximize}
              title={isFullscreen ? "还原" : "最大化"}
              aria-label={isFullscreen ? "还原" : "最大化"}
              className="flex h-8 w-8 items-center justify-center rounded-md text-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={closeApp}
              title="关闭"
              aria-label="关闭"
              className="flex h-8 w-8 items-center justify-center rounded-md text-foreground/70 transition-colors hover:bg-destructive hover:text-destructive-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          )}
        </div>
      </div>

      {/* 移动端全屏搜索面板（2026-08-22 UIUX P1 修复） */}
      <Sheet
        open={mobileSearchOpen}
        onClose={() => setMobileSearchOpen(false)}
        title="搜索"
        maxHeight="70dvh"
      >
        <div ref={mobileBoxRef} className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            id="mobile-search-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索项目、任务、成员…"
            className="h-11 w-full rounded-md border border-input bg-background pl-10 pr-4 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          />

          {open && query.trim() && (
            <div className="mt-2 max-h-[50vh] overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-lg">
              {loading ? (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  搜索中…
                </div>
              ) : hasResults ? (
                <div className="py-1">
                  {results!.projects.length > 0 && (
                    <SearchGroup label="项目">
                      {results!.projects.map((p) => (
                        <SearchItem
                          key={p.id}
                          onClick={() => {
                            go(`/projects/${p.id}`);
                            setMobileSearchOpen(false);
                          }}
                        >
                          <FolderKanban className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">
                            <span className="font-mono text-xs text-primary">
                              {p.code}
                            </span>{" "}
                            {p.name}
                          </span>
                        </SearchItem>
                      ))}
                    </SearchGroup>
                  )}
                  {results!.tasks.length > 0 && (
                    <SearchGroup label="任务">
                      {results!.tasks.map((t) => (
                        <SearchItem
                          key={t.id}
                          onClick={() => {
                            go("/tasks");
                            setMobileSearchOpen(false);
                          }}
                        >
                          <CheckSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">
                            {t.title}
                            {t.project?.code && (
                              <span className="font-mono text-xs text-muted-foreground">
                                {" "}
                                · {t.project.code}
                              </span>
                            )}
                          </span>
                        </SearchItem>
                      ))}
                    </SearchGroup>
                  )}
                  {results!.users.length > 0 && (
                    <SearchGroup label="成员">
                      {results!.users.map((u) => (
                        <SearchItem
                          key={u.id}
                          onClick={() => {
                            go("/organization");
                            setMobileSearchOpen(false);
                          }}
                        >
                          <UserIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">
                            {u.name || u.email}
                            <span className="text-xs text-muted-foreground">
                              {" "}
                              · {u.email}
                            </span>
                          </span>
                        </SearchItem>
                      ))}
                    </SearchGroup>
                  )}
                </div>
              ) : (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  未找到匹配结果
                </div>
              )}
            </div>
          )}
        </div>
      </Sheet>
    </header>
  );
}

function SearchGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="py-1">
      <p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      {children}
    </div>
  );
}

function SearchItem({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm hover:bg-muted"
    >
      {children}
    </button>
  );
}
