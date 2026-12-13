// ============================================
// backend/src/index.js - Cloudflare Worker entry point
// ============================================

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (request.method === "GET" && url.pathname === "/api/health") {
            return Response.json({
                success: true,
                service: "sourcemarket-api",
                status: "online",
                database_binding: Boolean(env.DB),
                timestamp: new Date().toISOString()
            });
        }

        return Response.json({
            success: false,
            error: "NOT_FOUND"
        }, {
            status: 404
        });
    }
};
