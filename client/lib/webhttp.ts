import { clearAuth } from "../methods/auth";

export class HttpClientService {
    private static instance: HttpClientService;
    private constructor() {}
    public static getInstance(): HttpClientService {
        if (!HttpClientService.instance) {
            HttpClientService.instance = new HttpClientService();
        }
        return HttpClientService.instance;
    }

    public async post(url: string, body: any) {
        const headerToken = localStorage.getItem("access_token") || "";
        // The server prefers body.auth over the token header.
        const requestToken = body?.auth || headerToken;
        const data = await fetch(url, {
            method: "post",
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json", Token: headerToken },
        }).then((r) => r.json());

        if (data?.success === false && data.message === "Authorization failed"
            && requestToken && requestToken === localStorage.getItem("access_token")) {
            clearAuth();
            const page = window.location.pathname.replace(/\/+$/, "").toLowerCase();
            if (page !== "/auth" && page !== "/fill" && page !== "/sign") {
                // Re-enter the route guard at the current URL so login can restore it.
                window.location.reload();
            }
        }

        return data;
    }
}
