// ============================================
// pages/_worker.js - SourceMarket Pages Router
// ============================================

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
            if (!env.API) {
                return Response.json({
                    success: false,
                    error: "API_SERVICE_UNAVAILABLE"
                }, {
                    status: 503
                });
            }

            return env.API.fetch(request);
        }

        return env.ASSETS.fetch(request);
    }
};
