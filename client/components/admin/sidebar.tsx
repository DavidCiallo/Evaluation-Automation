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

export function MobileSidebar({ onNavigate, onClose }: { onNavigate: () => void; onClose: () => void }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-[60] [--mobile-nav-width:min(13rem,85%)] md:hidden">
      <button type="button" tabIndex={-1} aria-label="收起导航" onClick={onClose}
        className="pointer-events-auto absolute inset-y-0 right-0 left-[var(--mobile-nav-width)] bg-black/40" />
      <aside
        id="mobile-navigation"
        aria-label="移动导航"
        className="bg-sidebar text-sidebar-foreground pointer-events-auto absolute inset-y-0 left-0 flex w-[var(--mobile-nav-width)] flex-col border-r shadow-lg"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose()
        }}
      >
        <SidebarBody onNavigate={onNavigate} onClose={onClose} />
      </aside>
    </div>
  )
}

function SidebarItem({
  item,
  onNavigate,
}: {
  item: NavItem
  onNavigate?: () => void
}) {
  const Icon = item.icon
  return (
    <NavLink
      to={item.href}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          "group flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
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
