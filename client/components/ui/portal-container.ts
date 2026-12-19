import { createContext } from "react"

// Undefined means there is no workspace tab. Null means its host is mounting.
export const PortalContainerContext = createContext<HTMLElement | null | undefined>(undefined)
