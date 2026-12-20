import { NavLink } from "react-router-dom"
import {
  LayoutDashboard,
  Headset,
  ClipboardList,
  FileCheck2,
  FileSpreadsheet,
  Zap,
  Inbox,
  Users,
  IdCard,
  Settings,
  BarChart3,
  Bot,
  Mail,
  ListChecks,
  X,
  Ellipsis,
  type LucideIcon,
} from "lucide-react"

import { cn } from "@/client/lib/utils"
import logoUrl from "@/client/assets/logo.svg"

type NavItem = {
  title: string
  href: string
  icon: LucideIcon
}

const mainNav: NavItem[] = [
  { title: "总览仪表盘", href: "/dashboard", icon: LayoutDashboard },
  { title: "客服工作台", href: "/workbench", icon: Headset },
  { title: "会话工单", href: "/cases", icon: Inbox },
  { title: "客户进程", href: "/orders", icon: ClipboardList },
  { title: "确认单管理", href: "/contracts", icon: FileCheck2 },
  { title: "表单管理", href: "/surveys", icon: FileSpreadsheet },
  { title: "自动化引擎", href: "/automation", icon: Zap },
  { title: "客户档案", href: "/customers", icon: IdCard },
  { title: "邮件中心", href: "/emails", icon: Mail },
  { title: "自动化任务", href: "/jobs", icon: ListChecks },
  { title: "客服账号", href: "/account", icon: Users },
]

const secondaryNav: NavItem[] = [
  { title: "统计管理", href: "/statistics", icon: BarChart3 },
  { title: "智能体配置", href: "/agent-config", icon: Bot },
  { title: "系统配置", href: "/settings", icon: Settings },
]

function SidebarBody({ onNavigate, onClose }: { onNavigate?: () => void; onClose?: () => void }) {
  return (
    <>
      <div className="flex h-16 shrink-0 items-center gap-2 border-b px-3">
        <img src={logoUrl} alt="" className="size-7 shrink-0" aria-hidden="true" />
        <span className="flex-1 whitespace-nowrap text-[17px] font-semibold tracking-tight">签证自动化中枢</span>
        {onClose && (
          <button type="button" autoFocus aria-label="关闭导航" onClick={onClose}
            className="hover:bg-sidebar-accent flex size-7 shrink-0 items-center justify-center rounded">
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto p-3">
        <p className="text-muted-foreground px-3 pb-2 pt-2 text-xs font-semibold uppercase tracking-wider">
          工作区
        </p>
        {mainNav.map((item) => (
          <SidebarItem key={item.href} item={item} onNavigate={onNavigate} />
        ))}

        <p className="text-muted-foreground px-3 pb-2 pt-6 text-xs font-semibold uppercase tracking-wider">
          管理
        </p>
        {secondaryNav.map((item) => (
          <SidebarItem key={item.href} item={item} onNavigate={onNavigate} />
        ))}
      </nav>

      <div className="border-t p-3">
        <div className="bg-sidebar-accent text-sidebar-accent-foreground rounded-lg p-3 text-xs">
          <p className="font-medium">NOWORRY 签证中枢</p>
          <p className="text-muted-foreground mt-1">订单流水线 · 自动化追踪</p>
        </div>
      </div>
    </>
  )
}

export function DesktopSidebar() {
  return (
    <aside className="bg-sidebar text-sidebar-foreground hidden h-screen w-48 shrink-0 flex-col border-r md:flex">
      <SidebarBody />
    </aside>
  )
}

const mobilePrimary = [
  { href: "/dashboard", title: "首页", icon: LayoutDashboard },
  { href: "/workbench", title: "工作台", icon: Headset },
  { href: "/orders", title: "订单", icon: ClipboardList },
  { href: "/emails", title: "邮箱", icon: Mail },
]

const mobileItemClass = "flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1 text-[11px] font-medium"

export function MobileNavigation({ moreOpen, onToggleMore, onNavigate }: {
  moreOpen: boolean
  onToggleMore: () => void
  onNavigate: () => void
}) {
  return (
    <nav aria-label="手机常用导航" className="bg-background grid shrink-0 grid-cols-5 gap-1 border-t px-2 pt-1 pb-[max(.25rem,env(safe-area-inset-bottom))] md:hidden">
      {mobilePrimary.map(({ title, href, icon: Icon }) => (
        <NavLink
          key={href}
          to={href}
          onClick={onNavigate}
          className={({ isActive }) => cn(mobileItemClass,
            isActive && !moreOpen ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted")}
        >
          <Icon className="size-5" aria-hidden="true" />
          <span>{title}</span>
        </NavLink>
      ))}
      <button
        id="mobile-more-toggle"
        type="button"
        aria-expanded={moreOpen}
        aria-controls={moreOpen ? "mobile-page-menu" : undefined}
        className={cn(mobileItemClass, moreOpen ? "bg-primary/10 text-primary" : "text-muted-foreground")}
        onClick={onToggleMore}
      >
        <Ellipsis className="size-5" aria-hidden="true" />
        <span>更多</span>
      </button>
    </nav>
  )
}

export function MobilePageMenu({ onNavigate, onClose }: { onNavigate: () => void; onClose: () => void }) {
  return (
    <nav
      id="mobile-page-menu"
      aria-label="更多页面"
      className="bg-background absolute inset-0 z-[60] overflow-y-auto px-4 py-3 md:hidden"
      onKeyDown={(event) => { if (event.key === "Escape") onClose() }}
    >
      <div className="mb-4 flex items-center gap-2 border-b pb-3">
        <img src={logoUrl} alt="" className="size-8 shrink-0" />
        <h2 className="min-w-0 flex-1 text-lg font-semibold">签证自动化中枢</h2>
        <button type="button" autoFocus aria-label="关闭更多页面" onClick={onClose}
          className="hover:bg-muted flex size-10 shrink-0 items-center justify-center rounded-md">
          <X className="size-5" aria-hidden="true" />
        </button>
      </div>
      {[
        { name: "工作区", items: mainNav.filter((item) => !mobilePrimary.some((primary) => primary.href === item.href)) },
        { name: "管理", items: secondaryNav },
      ].map(({ name, items }) => (
        <section key={name} className="mb-4 space-y-2">
          <h3 className="text-muted-foreground text-xs font-medium">{name}</h3>
          <div className="grid grid-cols-2 gap-2">
            {items.map((item) => <SidebarItem key={item.href} item={item} onNavigate={onNavigate} mobile />)}
          </div>
        </section>
      ))}
    </nav>
  )
}

function SidebarItem({
  item,
  onNavigate,
  mobile = false,
}: {
  item: NavItem
  onNavigate?: () => void
  mobile?: boolean
}) {
  const Icon = item.icon
  return (
    <NavLink
      to={item.href}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          "group flex min-w-0 items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors",
          mobile && "min-h-12 border",
          isActive
            ? "bg-sidebar-primary text-sidebar-primary-foreground"
            : "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground text-sidebar-foreground/80"
        )
      }
    >
      <Icon className="size-4" />
      <span className="flex-1">{item.title}</span>

    </NavLink>
  )
}
