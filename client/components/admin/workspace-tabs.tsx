import { Activity, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ReactNode, RefObject } from "react"
import { Routes, useLocation, useNavigate } from "react-router-dom"
import type { Location } from "react-router-dom"
import { Home, X } from "lucide-react"

import { cn } from "@/client/lib/utils"
import { PortalContainerContext } from "@/client/components/ui/portal-container"
import { getWorkspaceTitle } from "./workspace-title"

const HOME: Location = { pathname: "/dashboard", search: "", hash: "", state: null, key: "home" }
const TabTitleContext = createContext<((title: string) => void) | null>(null)
const TabActiveContext = createContext<Readonly<RefObject<boolean>> | null>(null)

export function useWorkspaceTabIsActive() {
  const active = useContext(TabActiveContext)
  const standalone = useRef(false)
  useLayoutEffect(() => {
    standalone.current = true
    return () => { standalone.current = false }
  }, [])
  return active ?? standalone
}

export function useWorkspaceTabTitle(title: string | null | undefined) {
  const setTitle = useContext(TabTitleContext)
  useEffect(() => {
    if (title) setTitle?.(title)
  }, [title, setTitle])
}

function tabKey(location: Location) {
  const path = location.pathname.replace(/\/+$/, "") || "/"
  if (path === "/") return path
  let segments = path.slice(1).split("/")
  try {
    // Match React Router's decoding without changing the Location used for navigation.
    segments = segments.map((segment) => decodeURIComponent(segment).replace(/\//g, "%2F"))
  } catch {
    // React Router matches the original path if any segment is malformed.
  }
  const [root, ...params] = segments
  const section = root.toLowerCase()
  if (!params.length) return `/${section}`
  if (params.length === 1 && ["orders", "cases", "workbench"].includes(section)) {
    return `/${section}/${encodeURIComponent(params[0].replace(/%2F/g, "/"))}`
  }
  return path
}

function tabId(path: string) {
  return `workspace-tab-${encodeURIComponent(path)}`
}

function WorkspacePane({ location, active, navigationOpen, setTitle, children }: {
  location: Location
  active: boolean
  navigationOpen: boolean
  setTitle: (path: string, title: string) => void
  children: ReactNode
}) {
  const path = tabKey(location)
  const pane = useRef<HTMLElement>(null)
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null)
  // Activity can detach refs when a tab hides; keep its existing portal host.
  const attachPortalHost = useCallback((host: HTMLDivElement | null) => {
    if (host) setPortalHost(host)
  }, [])
  const scrollTop = useRef(0)
  const isActive = useRef(false)
  const updateTitle = useCallback((title: string) => setTitle(path, title), [path, setTitle])

  useLayoutEffect(() => {
    isActive.current = active
    if (active && pane.current) pane.current.scrollTop = scrollTop.current
    return () => { isActive.current = false }
  }, [active])

  return (
    <Activity mode={active ? "visible" : "hidden"}>
      <div inert={navigationOpen} className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
        <section
          ref={pane}
          id={`${tabId(path)}-panel`}
          role="tabpanel"
          tabIndex={active ? 0 : -1}
          aria-labelledby={tabId(path)}
          className="bg-muted/30 flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-3 sm:p-4 lg:p-6"
          onScroll={(event) => { if (active) scrollTop.current = event.currentTarget.scrollTop }}
        >
          <TabActiveContext.Provider value={isActive}>
            <TabTitleContext.Provider value={updateTitle}>
              <PortalContainerContext.Provider value={portalHost}>
                <Routes location={location}>{children}</Routes>
              </PortalContainerContext.Provider>
            </TabTitleContext.Provider>
          </TabActiveContext.Provider>
        </section>
        <div ref={attachPortalHost} />
      </div>
    </Activity>
  )
}

export function WorkspaceTabs({ children, navigationOverlay, onSelectTab }: {
  children: ReactNode
  navigationOverlay?: ReactNode
  onSelectTab?: () => void
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const currentPath = tabKey(location)
  const [tabs, setTabs] = useState<Location[]>(() => currentPath === HOME.pathname ? [location] : [HOME, location])
  const [titles, setTitles] = useState<Record<string, string>>({})
  const closingPath = useRef<string | null>(null)
  const tabList = useRef<HTMLDivElement>(null)
  const activeButton = useRef<HTMLButtonElement>(null)
  const activeTab = useRef<HTMLDivElement>(null)
  const restoreTabFocus = useRef(false)

  useLayoutEffect(() => {
    const closed = closingPath.current
    closingPath.current = null
    setTabs((previous) => {
      const next = closed ? previous.filter((item) => tabKey(item) !== closed) : previous
      const index = next.findIndex((item) => tabKey(item) === currentPath)
      if (index < 0) return [...next, location]
      if (next[index] === location) return next
      return next.map((item, i) => i === index ? location : item)
    })
    if (closed) setTitles((previous) => {
      const next = { ...previous }
      delete next[closed]
      return next
    })
  }, [currentPath, location])

  useLayoutEffect(() => {
    const button = activeButton.current
    if (!button) return
    activeTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
    if (restoreTabFocus.current) {
      restoreTabFocus.current = false
      button.focus({ preventScroll: true })
    }
  }, [currentPath, tabs])

  useLayoutEffect(() => {
    const list = tabList.current
    const tab = activeTab.current
    if (!list || !tab) return
    const observer = new ResizeObserver(() => {
      tab.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
    observer.observe(list)
    observer.observe(tab)
    return () => observer.disconnect()
  }, [currentPath, tabs])

  const setTitle = useCallback((path: string, title: string) => {
    setTitles((previous) => previous[path] === title ? previous : { ...previous, [path]: title })
  }, [])

  function selectTab(tab: Location, replace = false) {
    onSelectTab?.()
    if (tabKey(tab) === currentPath) return
    const { pathname, search, hash, state } = tab
    navigate({ pathname, search, hash }, { state, replace })
  }

  function closeTab(index: number) {
    const path = tabKey(tabs[index])
    if (path === HOME.pathname) return
    restoreTabFocus.current = true
    if (path === currentPath) {
      closingPath.current = path
      selectTab(tabs[index - 1], true)
      return
    }
    setTabs((previous) => previous.filter((tab) => tabKey(tab) !== path))
    setTitles((previous) => {
      const next = { ...previous }
      delete next[path]
      return next
    })
  }

  return (
    <>
      <div ref={tabList} role="tablist" aria-label="工作区标签页" className="bg-muted/40 flex shrink-0 items-end gap-1 overflow-x-auto border-b px-2 pt-1.5 md:px-4 md:pt-2">
        {tabs.map((tab, index) => {
          const path = tabKey(tab)
          const active = path === currentPath
          const home = path === HOME.pathname
          const title = titles[path] || getWorkspaceTitle(path)
          return (
            <div key={path} ref={active ? activeTab : undefined} className={cn(
              "group flex shrink-0 items-center rounded-t-md border border-b-0 text-sm",
              active ? "border-border bg-background text-foreground" : "text-muted-foreground hover:bg-background/70 border-transparent",
            )}>
              <button
                ref={active ? activeButton : undefined}
                id={tabId(path)}
                type="button"
                role="tab"
                aria-selected={active}
                aria-keyshortcuts={home ? undefined : "Delete"}
                aria-controls={`${tabId(path)}-panel`}
                tabIndex={active ? 0 : -1}
                title={title}
                className={cn("flex h-8 min-w-0 items-center md:h-9 gap-1.5 px-3", !home && "pr-1", active && "font-medium")}
                onClick={() => selectTab(tab)}
                onKeyDown={(event) => {
                  let next: number
                  switch (event.key) {
                    case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break
                    case "ArrowRight": next = (index + 1) % tabs.length; break
                    case "Home": next = 0; break
                    case "End": next = tabs.length - 1; break
                    case "Delete":
                      if (!home) {
                        event.preventDefault()
                        closeTab(index)
                      }
                      return
                    default: return
                  }
                  event.preventDefault()
                  selectTab(tabs[next])
                  document.getElementById(tabId(tabKey(tabs[next])))?.focus()
                }}
              >
                {home && <Home className="size-3.5 shrink-0" aria-hidden="true" />}
                <span className="max-w-36 truncate sm:max-w-56">{home ? "首页" : title}</span>
              </button>
              {!home && (
                <button
                  type="button"
                  aria-label={"关闭 " + title}
                  tabIndex={-1}
                  className="hover:bg-muted focus-visible:bg-muted mx-1.5 flex size-6 items-center justify-center rounded"
                  onClick={() => closeTab(index)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <main className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {tabs.map((tab) => (
          <WorkspacePane key={tabKey(tab)} location={tab} active={tabKey(tab) === currentPath} navigationOpen={Boolean(navigationOverlay)} setTitle={setTitle}>
            {children}
          </WorkspacePane>
        ))}
        {navigationOverlay}
      </main>
    </>
  )
}
