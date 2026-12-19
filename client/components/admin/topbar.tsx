import { useLocation } from "react-router-dom"
import { Bell, Menu } from "lucide-react"

import { Button } from "@/client/components/ui/button"
import { Separator } from "@/client/components/ui/separator"
import { ThemeToggle } from "@/client/components/theme-toggle"
import { UserMenu } from "@/client/components/admin/user-menu"

import { getWorkspaceTitle } from "./workspace-title"

export function Topbar({ mobileNavOpen, onToggleMobileNav }: { mobileNavOpen: boolean; onToggleMobileNav: () => void }) {
  const { pathname } = useLocation()
  const title = getWorkspaceTitle(pathname.replace(/\/+$/, ""))

  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/60 sticky top-0 z-30 flex h-16 items-center gap-2 border-b px-4 backdrop-blur sm:gap-4 sm:px-6">
      <Button
        variant="ghost"
        size="icon"
        className="md:hidden"
        id="mobile-nav-toggle"
        aria-expanded={mobileNavOpen}
        aria-controls={mobileNavOpen ? "mobile-navigation" : undefined}
        onClick={onToggleMobileNav}
        aria-label="Open navigation"
      >
        <Menu className="size-5" />
      </Button>

      <h1 className="hidden text-lg font-semibold tracking-tight sm:block">
        {title}
      </h1>

      <div className="ml-auto flex items-center gap-1 sm:gap-2">
        <Button variant="ghost" size="icon" className="relative">
          <Bell className="size-4" />
          <span className="bg-destructive absolute right-1.5 top-1.5 size-2 rounded-full" />
          <span className="sr-only">Notifications</span>
        </Button>
        <ThemeToggle />
        <Separator orientation="vertical" className="mx-1 hidden h-6 sm:block" />
        <UserMenu />
      </div>
    </header>
  )
}
