import { Sidebar, Header } from '@/components/layout/sidebar'

interface DashboardLayoutProps {
  children: React.ReactNode
}

export function DashboardLayout({ children }: DashboardLayoutProps) {
  return (
    <div className="min-h-screen bg-background">
      <Sidebar />
      {/* --sb-w 由 Sidebar 同步（展开=用户拖拽宽度 220-340px，折叠=64px），跟随宽度过渡 */}
      <div className="transition-[padding] duration-200 ease-out lg:pl-[var(--sb-w)]">
        <Header />
        {/* page-enter：主内容区上浮淡入（主题统一动效，prefers-reduced-motion 自动禁用） */}
        <main className="container mx-auto py-6 page-enter">
          {children}
        </main>
      </div>
    </div>
  )
}