"use client";

/**
 * 新侧边栏布局（P0-3）—— 依据《开发文档-项目管理系统重构》§8.1、附录 A
 *
 * 七组导航：项目 / 组织架构 / 文件 / 视图 / IM / 待办 / 管理（+顶部工作台）
 *  - 消息：角标接 chat store 的 unreadTotal（P4-3 实时未读）；待办：todoCount 接 notification store 的 todoUnread（P5 已接，免打扰开启时静默）
 *  - 管理（系统管理）：仅 ADMIN 可见
 *  - 组织架构 / 文件 / 视图(甘特·流程·表格·图表) / IM / 待办：占位页，由 P0-4 / P2 / P3 / P4 交付
 * 风格沿用现有 Radix + tailwind 组件体系（Button/Badge/cn）。
 */

import { isDesktopApp } from "@/lib/pm-desktop";
import { useEffect, useRef, useState } from "react";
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

interface NavGroup {
  label: string | null; // null = 无分组标题的独立入口（工作台）
  items: NavItem[];
  adminOnly?: boolean;
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: null,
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
    items: [
      { name: "文件目录", href: "/files", icon: FolderOpen, pageKey: "files" },
    ],
  },
  {
    label: "IM",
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
    items: [
      { name: "向导中心", href: "/wizards", icon: Compass }, // 无 pageKey：不参与页面权限控制，全员可见
      { name: "帮助中心", href: "/help", icon: HelpCircle }, // 无 pageKey：不参与页面权限控制，全员可见
    ],
  },
];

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

// ───────────────────────────── Sidebar ─────────────────────────────

interface SidebarProps {
  className?: string;
}

export function Sidebar({ className }: SidebarProps) {
  const pathname = usePathname();
  const { user } = useAuthStore();
  const doLogout = useLogout();
  const { sidebarOpen, setSidebarOpen, mobileMenuOpen, setMobileMenuOpen } =
    useAppStore();
  const unreadTotal = useChatStore((s) => s.unreadTotal);
  const { theme, setTheme } = useTheme();
  // 分组折叠持久化（2026-08-22 UIUX P2 修复：localStorage 记忆用户偏好）
  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >(() => {
    if (typeof window === "undefined") return {};
    try {
      return JSON.parse(localStorage.getItem("pm-sidebar-collapsed") ?? "{}");
    } catch {
      return {};
    }
  });
  const toggleGroup = (groupKey: string) => {
    setCollapsedGroups((s) => {
      const next = { ...s, [groupKey]: !s[groupKey] };
      try {
        localStorage.setItem("pm-sidebar-collapsed", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const isAdmin = user?.role === "ADMIN";
  const pages = user?.pages;

  const isActive = (href: string, exact = false) =>
    href === "/"
      ? pathname === "/"
      : exact
        ? pathname === href
        : pathname === href || pathname.startsWith(href + "/");

  const handleLogout = () => {
    // 20260908 生产审计修复 P1-3：先调服务端 /api/auth/logout 吊销令牌，再清本地
    void doLogout();
  };

  const renderNav = (mobile: boolean, sbCollapsed: boolean) => (
    <nav
      className={cn(
        "flex-1 overflow-y-auto py-4",
        sbCollapsed ? "space-y-2 px-2" : "space-y-4 px-3",
      )}
    >
      {NAV_GROUPS.filter((g) => !g.adminOnly || isAdmin)
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              !item.pageKey ||
              !pages ||
              pages.includes(item.pageKey) ||
              isAdmin,
          ),
        }))
        .filter((group) => group.items.length > 0)
        .map((group, gi) => {
          const groupKey = group.label ?? `top-${gi}`;
          const collapsed = collapsedGroups[groupKey];
          return (
            <div key={groupKey}>
              {group.label && !sbCollapsed && (
                <button
                  type="button"
                  onClick={() => !mobile && toggleGroup(groupKey)}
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
              {group.label && sbCollapsed && (
                <div className="mb-2 border-t pt-2" />
              )}
              <div className={cn("space-y-1", collapsed && "hidden")}>
                {group.items.map((item) => {
                  const active = isActive(item.href, item.exact);
                  const badgeCount = item.badge === "unread" ? unreadTotal : 0;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={cn(
                        "group relative flex items-center rounded-md py-2 text-sm font-medium transition-colors duration-150",
                        sbCollapsed
                          ? "justify-center px-0"
                          : "justify-between px-3",
                        active
                          ? "bg-primary/10 text-primary font-semibold"
                          : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                      onClick={() => mobile && setMobileMenuOpen(false)}
                      title={sbCollapsed ? item.name : undefined}
                    >
                      {/* Linear 风格选中指示条：左侧 2px 主色圆角短条 */}
                      {active && (
                        <span
                          aria-hidden
                          className={cn(
                            "absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-primary",
                            sbCollapsed &&
                              "left-1/2 top-auto bottom-0 h-0.5 w-4 -translate-x-1/2 translate-y-0",
                          )}
                        />
                      )}
                      <span className="flex items-center">
                        <item.icon
                          className={cn(
                            "h-[18px] w-[18px] shrink-0 transition-transform duration-150 group-hover:scale-[1.06]",
                            !sbCollapsed && "mr-3",
                          )}
                        />
                        {!sbCollapsed && item.name}
                      </span>
                      {!sbCollapsed && (
                        <span className="flex items-center gap-1">
                          {badgeCount > 0 && (
                            <Badge className="h-5 min-w-[20px] rounded-full px-1 text-[10px] leading-none">
                              {badgeCount > 99 ? "99+" : badgeCount}
                            </Badge>
                          )}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
    </nav>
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
      {renderNav(mobile, sbCollapsed)}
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

      {/* Desktop sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 hidden flex-col border-r bg-[hsl(var(--sidebar))] lg:flex",
          sidebarOpen ? "w-60" : "w-16",
          className,
        )}
      >
        {sidebarInner(false, !sidebarOpen)}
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
