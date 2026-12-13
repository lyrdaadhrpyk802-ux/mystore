// ============================================
// backend/src/index.js - SourceMarket API
// ============================================

const APP_ORIGIN = "https://sourcemarket.pages.dev";
const RESEND_ENDPOINT = "https://api.resend.com/emails";
const OTP_LIFETIME_MS = 5 * 60 * 1000;

function json(data, status = 200, origin = null) {
    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    if (origin === APP_ORIGIN) {
        headers["Access-Control-Allow-Origin"] = APP_ORIGIN;
        headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        headers["Access-Control-Allow-Headers"] = "Content-Type";
        headers["Vary"] = "Origin";
    }

    return new Response(JSON.stringify(data), {
        status,
        headers
    });
}

function normalizeEmail(value) {
    if (typeof value !== "string") return null;

    const email = value.trim().toLowerCase();

    if (
        email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
        return null;
    }

    return email;
}

function randomId() {
    return crypto.randomUUID();
}

function generateOtp() {
    const values = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / 1000000) * 1000000;

    do {
        crypto.getRandomValues(values);
    } while (values[0] >= limit);

    return String(values[0] % 1000000).padStart(6, "0");
}

async function hashOtp(email, code, secret) {
    const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        {
            name: "HMAC",
            hash: "SHA-256"
        },
        false,
        ["sign"]
    );

    const signature = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${email}:${code}`)
    );

    return Array.from(new Uint8Array(signature))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

async function sendOtpEmail(email, code, apiKey) {
    const response = await fetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            from: "SourceMarket <onboarding@resend.dev>",
            to: [email],
            subject: "کد ورود به SourceMarket",
            text: `کد ورود شما: ${code}\n\nاین کد تا ۵ دقیقه معتبر است.\nاگر شما درخواست ورود نداده‌اید، این ایمیل را نادیده بگیرید.`,
            html: `
                <div dir="rtl" style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px">
                    <h2>ورود به SourceMarket</h2>
                    <p>کد تأیید شما:</p>
                    <div style="font-size:32px;font-weight:bold;letter-spacing:8px;padding:20px;background:#f3f0fa;text-align:center;border-radius:12px">
                        ${code}
                    </div>
                    <p>این کد تا ۵ دقیقه معتبر است.</p>
                    <p>اگر شما درخواست ورود نداده‌اید، این ایمیل را نادیده بگیرید.</p>
                </div>
            `
        })
    });

    if (!response.ok) {
        throw new Error("EMAIL_PROVIDER_ERROR");
    }

    return response.json();
}

async function requestOtp(request, env, origin) {
    if (!env.DB || !env.RESEND_API_KEY || !env.OTP_HASH_SECRET) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const contentType = request.headers.get("Content-Type") || "";

    if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
        return json({
            success: false,
            error: "UNSUPPORTED_CONTENT_TYPE"
        }, 415, origin);
    }

    const contentLength = request.headers.get("Content-Length");

    if (
        contentLength !== null &&
        (!/^\\d+$/.test(contentLength) || Number(contentLength) > 2048)
    ) {
        return json({
            success: false,
            error: "REQUEST_TOO_LARGE"
        }, 413, origin);
    }

    let rawBytes;

    try {
        const reader = request.body?.getReader();

        if (!reader) {
            return json({
                success: false,
                error: "INVALID_REQUEST_BODY"
            }, 400, origin);
        }

        const chunks = [];
        let totalBytes = 0;

        try {
            while (true) {
                const result = await reader.read();

                if (result.done) break;

                totalBytes += result.value.byteLength;

                if (totalBytes > 2048) {
                    await reader.cancel();

                    return json({
                        success: false,
                        error: "REQUEST_TOO_LARGE"
                    }, 413, origin);
                }

                chunks.push(result.value);
            }
        } finally {
            reader.releaseLock();
        }

        rawBytes = new Uint8Array(totalBytes);
        let offset = 0;

        for (const chunk of chunks) {
            rawBytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
    } catch {
        return json({
            success: false,
            error: "INVALID_REQUEST_BODY"
        }, 400, origin);
    }

    let rawBody;

    try {
        rawBody = new TextDecoder("utf-8", {
            fatal: true
        }).decode(rawBytes);
    } catch {
        return json({
            success: false,
            error: "INVALID_REQUEST_BODY"
        }, 400, origin);
    }

    let body;

    try {
        body = JSON.parse(rawBody);
    } catch {
        return json({
            success: false,
            error: "INVALID_JSON"
        }, 400, origin);
    }

    if (
        body === null ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        return json({
            success: false,
            error: "INVALID_REQUEST_BODY"
        }, 400, origin);
    }

    const email = normalizeEmail(body.email);

    if (!email) {
        return json({
            success: false,
            error: "INVALID_EMAIL"
        }, 400, origin);
    }

    const now = new Date();
    const expiresAt = new Date(
        now.getTime() + OTP_LIFETIME_MS
    ).toISOString();

    const code = generateOtp();
    const codeHash = await hashOtp(
        email,
        code,
        env.OTP_HASH_SECRET
    );

    const otpId = randomId();

    const insertResult = await env.DB.prepare(`
        INSERT INTO email_otps (
            id,
            email,
            code_hash,
            expires_at
        )
        SELECT ?, ?, ?, ?
        WHERE
            (
                SELECT COUNT(*)
                FROM email_otps
                WHERE email = ?
                AND created_at >= datetime('now', '-60 seconds')
            ) = 0
            AND
            (
                SELECT COUNT(*)
                FROM email_otps
                WHERE email = ?
                AND created_at >= datetime('now', '-1 hour')
            ) < 3
    `).bind(
        otpId,
        email,
        codeHash,
        expiresAt,
        email,
        email
    ).run();

    if (!insertResult.meta || insertResult.meta.changes !== 1) {
        const limits = await env.DB.prepare(`
            SELECT
                SUM(
                    CASE
                        WHEN created_at >= datetime('now', '-60 seconds')
                        THEN 1 ELSE 0
                    END
                ) AS recent_count,
                COUNT(*) AS hourly_count
            FROM email_otps
            WHERE email = ?
            AND created_at >= datetime('now', '-1 hour')
        `).bind(email).first();

        if (limits && limits.recent_count > 0) {
            return json({
                success: false,
                error: "OTP_COOLDOWN",
                retry_after: 60
            }, 429, origin);
        }

        return json({
            success: false,
            error: "OTP_RATE_LIMIT",
            retry_after: 3600
        }, 429, origin);
    }

    try {
        await sendOtpEmail(
            email,
            code,
            env.RESEND_API_KEY
        );
    } catch {
        await env.DB.prepare(`
            UPDATE email_otps
            SET consumed_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).bind(otpId).run();

        return json({
            success: false,
            error: "EMAIL_SEND_FAILED"
        }, 502, origin);
    }

    await env.DB.prepare(`
        UPDATE email_otps
        SET consumed_at = CURRENT_TIMESTAMP
        WHERE email = ?
        AND id != ?
        AND consumed_at IS NULL
    `).bind(email, otpId).run();

    return json({
        success: true,
        message: "OTP_SENT",
        expires_in: 300
    }, 200, origin);
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const origin = request.headers.get("Origin");

        if (origin && origin !== APP_ORIGIN) {
            return json({
                success: false,
                error: "ORIGIN_NOT_ALLOWED"
            }, 403);
        }

        if (request.method === "OPTIONS") {
            if (origin !== APP_ORIGIN) {
                return new Response(null, { status: 403 });
            }

            return new Response(null, {
                status: 204,
                headers: {
                    "Access-Control-Allow-Origin": APP_ORIGIN,
                    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type",
                    "Access-Control-Max-Age": "86400",
                    "Vary": "Origin"
                }
            });
        }

        if (
            request.method === "GET" &&
            url.pathname === "/api/health"
        ) {
            return json({
                success: true,
                service: "sourcemarket-api",
                status: "online",
                database_binding: Boolean(env.DB),
                timestamp: new Date().toISOString()
            }, 200, origin);
        }

        if (
            request.method === "POST" &&
            url.pathname === "/api/auth/request-code"
        ) {
            try {
                return await requestOtp(request, env, origin);
            } catch {
                return json({
                    success: false,
                    error: "INTERNAL_ERROR"
                }, 500, origin);
            }
        }

        return json({
            success: false,
            error: "NOT_FOUND"
        }, 404, origin);
    }
};
