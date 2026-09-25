"use client";

/**
 * 断网提示条（P2-3）
 *
 * 数据源：桌面壳 Electron online/offline 事件（app:online-change → window.pmDesktop.onOnlineChange）。
 * 浏览器无该事件源 → 组件直接不渲染（零回归）。
 *
 * 表现：红底白字通栏，固定顶部；断网时滑入、恢复时滑出（300ms 过渡）。
 */

import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { isDesktopApp, onDesktopOnlineChange } from "@/lib/pm-desktop";

export function OfflineBanner() {
  const [inDesktop, setInDesktop] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (!isDesktopApp()) return;
    setInDesktop(true);
    // 初始态：参照浏览器 navigator.onLine（壳事件到达后由订阅纠正）
    setOffline(typeof navigator !== "undefined" && navigator.onLine === false);
    return onDesktopOnlineChange(({ online }) => setOffline(!online));
  }, []);

  if (!inDesktop) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed inset-x-0 top-0 z-[80] flex items-center justify-center gap-2 bg-red-600 px-3 py-1.5 text-sm font-medium text-white shadow-md transition-transform duration-300 ${
        offline ? "translate-y-0" : "-translate-y-full"
      }`}
    >
      <WifiOff className="h-4 w-4" aria-hidden="true" />
      网络连接已断开，正在重连…
    </div>
  );
}
