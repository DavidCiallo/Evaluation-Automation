import { useEffect, useState } from "react"
import type { ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { WorkspaceTabs } from "./workspace-tabs"

import { DesktopSidebar, MobileNavigation, MobilePageMenu } from "@/client/components/admin/sidebar"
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

  function closeMobileMenu() {
    setMobileOpen(false)
    document.getElementById("mobile-more-toggle")?.focus()
  }

  return (
    <div className="bg-background flex h-dvh w-full overflow-hidden">
      <DesktopSidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar />
        <WorkspaceTabs
          onSelectTab={() => setMobileOpen(false)}
          navigationOverlay={mobileOpen ? (
            <MobilePageMenu onNavigate={() => setMobileOpen(false)} onClose={closeMobileMenu} />
          ) : null}
        >
          {children}
        </WorkspaceTabs>
        <MobileNavigation
          moreOpen={mobileOpen}
          onToggleMore={() => setMobileOpen((open) => !open)}
          onNavigate={() => setMobileOpen(false)}
        />
      </div>
    </div>
  )
}
