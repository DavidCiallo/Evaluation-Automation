import { useEffect, useState } from "react"
import type { ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { WorkspaceTabs } from "./workspace-tabs"

import { DesktopSidebar, MobileSidebar } from "@/client/components/admin/sidebar"
import { Topbar } from "@/client/components/admin/topbar"

export function AdminLayout({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const { key } = useLocation()

  useEffect(() => { setMobileOpen(false) }, [key])

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 48rem)")
    const closeOnDesktop = () => { if (desktop.matches) setMobileOpen(false) }
    desktop.addEventListener("change", closeOnDesktop)
    return () => desktop.removeEventListener("change", closeOnDesktop)
  }, [])

  function closeMobileNav() {
    setMobileOpen(false)
    document.getElementById("mobile-nav-toggle")?.focus()
  }

  return (
    <div className="bg-background flex h-screen w-full overflow-hidden">
      <DesktopSidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar mobileNavOpen={mobileOpen} onToggleMobileNav={() => setMobileOpen((open) => !open)} />
        <WorkspaceTabs navigationOverlay={mobileOpen ? (
          <MobileSidebar onNavigate={() => setMobileOpen(false)} onClose={closeMobileNav} />
        ) : null}>
          {children}
        </WorkspaceTabs>
      </div>
    </div>
  )
}
