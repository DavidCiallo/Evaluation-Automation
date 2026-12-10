export enum AuthStatus {
    AUTH,
    NO_AUTH,
}

function syncTokenCookie(token: string | null): void {
    if (typeof document === "undefined") return;
    if (token) {
        document.cookie = `nw_token=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=86400`;
    } else {
        document.cookie = "nw_token=; Path=/; SameSite=Lax; Max-Age=0";
    }
}

export function getAuthStatus(): AuthStatus {
    const token = localStorage.getItem("access_token");
    return token ? AuthStatus.AUTH : AuthStatus.NO_AUTH;
}

export function getAuth(): string {
    const token = localStorage.getItem("access_token") || "";
    if (token && typeof document !== "undefined" && !document.cookie.includes("nw_token=")) {
        syncTokenCookie(token);
    }
    return token;
}

export function setAuth(token: string): void {
    localStorage.setItem("access_token", token);
    syncTokenCookie(token);
}

export function clearAuth(): void {
    localStorage.removeItem("access_token");
    syncTokenCookie(null);
}
