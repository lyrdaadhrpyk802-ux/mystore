import { putObject, getObject, deleteObject } from "./storage.js";
// ============================================
// backend/src/index.js - SourceMarket API
// ============================================

const APP_ORIGIN = "https://sourcemarket.pages.dev";
const RESEND_ENDPOINT = "https://api.resend.com/emails";

const OTP_LIFETIME_MS = 5 * 60 * 1000;
const SESSION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = "sm_session";

function json(data, status = 200, origin = null) {
    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    if (origin === APP_ORIGIN) {
        headers["Access-Control-Allow-Origin"] = APP_ORIGIN;
        headers["Access-Control-Allow-Credentials"] = "true";
        headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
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

function randomToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);

    return Array.from(bytes)
        .map(value => value.toString(16).padStart(2, "0"))
        .join("");
}

async function sha256(value) {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(value)
    );

    return Array.from(new Uint8Array(digest))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

function constantTimeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string") {
        return false;
    }

    let difference = a.length ^ b.length;
    const length = Math.max(a.length, b.length);

    for (let i = 0; i < length; i++) {
        difference |=
            (a.charCodeAt(i % (a.length || 1)) || 0) ^
            (b.charCodeAt(i % (b.length || 1)) || 0);
    }

    return difference === 0;
}

export async function hashOtp(email, code, secret) {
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

async function readJson(request, maxBytes = 2048) {
    const contentType = request.headers.get("Content-Type") || "";

    if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
        return {
            error: "UNSUPPORTED_CONTENT_TYPE",
            status: 415
        };
    }

    const contentLength = request.headers.get("Content-Length");

    if (
        contentLength !== null &&
        (!/^\d+$/.test(contentLength) ||
            Number(contentLength) > maxBytes)
    ) {
        return {
            error: "REQUEST_TOO_LARGE",
            status: 413
        };
    }

    if (!request.body) {
        return {
            error: "INVALID_REQUEST_BODY",
            status: 400
        };
    }

    let rawBytes;

    try {
        const reader = request.body.getReader();
        const chunks = [];
        let totalBytes = 0;

        try {
            while (true) {
                const result = await reader.read();

                if (result.done) break;

                totalBytes += result.value.byteLength;

                if (totalBytes > maxBytes) {
                    await reader.cancel();

                    return {
                        error: "REQUEST_TOO_LARGE",
                        status: 413
                    };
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
        return {
            error: "INVALID_REQUEST_BODY",
            status: 400
        };
    }

    let raw;

    try {
        raw = new TextDecoder("utf-8", {
            fatal: true
        }).decode(rawBytes);
    } catch {
        return {
            error: "INVALID_REQUEST_BODY",
            status: 400
        };
    }

    let body;

    try {
        body = JSON.parse(raw);
    } catch {
        return {
            error: "INVALID_JSON",
            status: 400
        };
    }

    if (
        body === null ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        return {
            error: "INVALID_REQUEST_BODY",
            status: 400
        };
    }

    return { body };
}

function generateOtp() {
    const values = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / 1000000) * 1000000;

    do {
        crypto.getRandomValues(values);
    } while (values[0] >= limit);

    return String(values[0] % 1000000).padStart(6, "0");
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

    const parsed = await readJson(request);

    if (parsed.error) {
        return json({
            success: false,
            error: parsed.error
        }, parsed.status, origin);
    }

    const email = normalizeEmail(parsed.body.email);

    if (!email) {
        return json({
            success: false,
            error: "INVALID_EMAIL"
        }, 400, origin);
    }

    const expiresAt = new Date(
        Date.now() + OTP_LIFETIME_MS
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
            id, email, code_hash, expires_at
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

        if (Number(limits?.recent_count || 0) > 0) {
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

function getCookie(request, name) {
    const cookieHeader = request.headers.get("Cookie") || "";

    for (const part of cookieHeader.split(";")) {
        const separator = part.indexOf("=");

        if (separator < 0) continue;

        const key = part.slice(0, separator).trim();
        const value = part.slice(separator + 1).trim();

        if (key === name) return value;
    }

    return null;
}

function sessionCookie(token) {
    return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_LIFETIME_MS / 1000}; HttpOnly; Secure; SameSite=Lax`;
}

function clearSessionCookie() {
    return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

async function getSession(request, env) {
    const token = getCookie(request, SESSION_COOKIE);

    if (
        !token ||
        !/^[a-f0-9]{64}$/.test(token)
    ) {
        return null;
    }

    const tokenHash = await sha256(token);

    return env.DB.prepare(`
        SELECT
            s.id AS session_id,
            s.user_id,
            s.expires_at,
            u.email,
            u.name,
            u.status
        FROM user_sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND julianday(s.expires_at) > julianday('now')
        AND u.status = 'active'
        LIMIT 1
    `).bind(tokenHash).first();
}

async function verifyOtp(request, env, origin) {
    if (!env.DB || !env.OTP_HASH_SECRET) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const parsed = await readJson(request);

    if (parsed.error) {
        return json({
            success: false,
            error: parsed.error
        }, parsed.status, origin);
    }

    const email = normalizeEmail(parsed.body.email);
    const code = parsed.body.code;

    if (!email) {
        return json({
            success: false,
            error: "INVALID_EMAIL"
        }, 400, origin);
    }

    if (
        typeof code !== "string" ||
        !/^\d{6}$/.test(code)
    ) {
        return json({
            success: false,
            error: "INVALID_CODE_FORMAT"
        }, 400, origin);
    }

    const otp = await env.DB.prepare(`
        SELECT id, code_hash, attempts
        FROM email_otps
        WHERE email = ?
        AND consumed_at IS NULL
        AND attempts < 5
        AND julianday(expires_at) > julianday('now')
        ORDER BY created_at DESC
        LIMIT 1
    `).bind(email).first();

    if (!otp) {
        return json({
            success: false,
            error: "OTP_INVALID_OR_EXPIRED"
        }, 400, origin);
    }

    const suppliedHash = await hashOtp(
        email,
        code,
        env.OTP_HASH_SECRET
    );

    if (!constantTimeEqual(suppliedHash, otp.code_hash)) {
        await env.DB.prepare(`
            UPDATE email_otps
            SET
                attempts = attempts + 1,
                consumed_at = CASE
                    WHEN attempts + 1 >= 5
                    THEN CURRENT_TIMESTAMP
                    ELSE consumed_at
                END
            WHERE id = ?
            AND consumed_at IS NULL
            AND attempts < 5
            AND julianday(expires_at) > julianday('now')
        `).bind(otp.id).run();

        return json({
            success: false,
            error: "INVALID_OTP",
            attempts_remaining: Math.max(
                0,
                4 - Number(otp.attempts || 0)
            )
        }, 400, origin);
    }

    const consumedAt = new Date().toISOString();

    const consumeResult = await env.DB.prepare(`
        UPDATE email_otps
        SET consumed_at = ?
        WHERE id = ?
        AND email = ?
        AND code_hash = ?
        AND consumed_at IS NULL
        AND attempts < 5
        AND julianday(expires_at) > julianday('now')
    `).bind(
        consumedAt,
        otp.id,
        email,
        suppliedHash
    ).run();

    if (!consumeResult.meta || consumeResult.meta.changes !== 1) {
        return json({
            success: false,
            error: "OTP_INVALID_OR_EXPIRED"
        }, 400, origin);
    }

    const proposedUserId = randomId();

    await env.DB.prepare(`
        INSERT OR IGNORE INTO users (id, email)
        VALUES (?, ?)
    `).bind(proposedUserId, email).run();

    const user = await env.DB.prepare(`
        SELECT id, email, name, status
        FROM users
        WHERE email = ?
        LIMIT 1
    `).bind(email).first();

    if (!user || user.status !== "active") {
        return json({
            success: false,
            error: "ACCOUNT_UNAVAILABLE"
        }, 403, origin);
    }

    const token = randomToken();
    const tokenHash = await sha256(token);
    const sessionId = randomId();

    const expiresAt = new Date(
        Date.now() + SESSION_LIFETIME_MS
    ).toISOString();

    await env.DB.prepare(`
        INSERT INTO user_sessions (
            id,
            user_id,
            token_hash,
            expires_at
        ) VALUES (?, ?, ?, ?)
    `).bind(
        sessionId,
        user.id,
        tokenHash,
        expiresAt
    ).run();

    const response = json({
        success: true,
        message: "AUTHENTICATED",
        user: {
            id: user.id,
            email: user.email,
            name: user.name
        },
        expires_in: SESSION_LIFETIME_MS / 1000
    }, 200, origin);

    response.headers.append(
        "Set-Cookie",
        sessionCookie(token)
    );

    return response;
}

async function getCurrentUser(request, env, origin) {
    if (!env.DB) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const session = await getSession(request, env);

    if (!session) {
        return json({
            success: false,
            error: "UNAUTHENTICATED"
        }, 401, origin);
    }

    return json({
        success: true,
        user: {
            id: session.user_id,
            email: session.email,
            name: session.name
        },
        expires_at: session.expires_at
    }, 200, origin);
}

async function logout(request, env, origin) {
    if (!env.DB) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const token = getCookie(request, SESSION_COOKIE);

    if (token && /^[a-f0-9]{64}$/.test(token)) {
        const tokenHash = await sha256(token);

        await env.DB.prepare(`
            UPDATE user_sessions
            SET revoked_at = CURRENT_TIMESTAMP
            WHERE token_hash = ?
            AND revoked_at IS NULL
        `).bind(tokenHash).run();
    }

    const response = json({
        success: true,
        message: "LOGGED_OUT"
    }, 200, origin);

    response.headers.append(
        "Set-Cookie",
        clearSessionCookie()
    );

    return response;
}


// ============================================
// Admin Authentication
// ============================================

const ADMIN_SESSION_COOKIE = "sm_admin_session";
const ADMIN_SESSION_SECONDS = 30 * 60;
const ADMIN_LOGIN_WINDOW_MINUTES = 15;
const ADMIN_LOGIN_MAX_ATTEMPTS = 5;

function base64UrlDecode(value) {
    if (
        typeof value !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(value)
    ) {
        return null;
    }

    try {
        const base64 = value
            .replace(/-/g, "+")
            .replace(/_/g, "/");

        const binary = atob(
            base64 + "=".repeat((4 - base64.length % 4) % 4)
        );

        return Uint8Array.from(
            binary,
            character => character.charCodeAt(0)
        );
    } catch {
        return null;
    }
}

function base64UrlEncode(bytes) {
    let binary = "";

    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }

    return btoa(binary)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
}

async function verifyAdminPassword(password, encodedHash) {
    if (
        typeof password !== "string" ||
        password.length < 1 ||
        password.length > 256 ||
        typeof encodedHash !== "string"
    ) {
        return false;
    }

    const parts = encodedHash.split("$");

    if (
        parts.length !== 4 ||
        parts[0] !== "pbkdf2_sha256" ||
        parts[1] !== "100000"
    ) {
        throw new Error("ADMIN_HASH_INVALID");
    }

    const salt = base64UrlDecode(parts[2]);
    const expected = base64UrlDecode(parts[3]);

    if (
        !salt ||
        salt.length !== 16 ||
        !expected ||
        expected.length !== 32
    ) {
        throw new Error("ADMIN_HASH_INVALID");
    }

    const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        "PBKDF2",
        false,
        ["deriveBits"]
    );

    const derived = new Uint8Array(
        await crypto.subtle.deriveBits(
            {
                name: "PBKDF2",
                salt,
                iterations: 100000,
                hash: "SHA-256"
            },
            key,
            256
        )
    );

    let difference = 0;

    for (let i = 0; i < expected.length; i++) {
        difference |= derived[i] ^ expected[i];
    }

    return difference === 0;
}

function adminSessionCookie(token) {
    return `${ADMIN_SESSION_COOKIE}=${token}; Path=/; Max-Age=${ADMIN_SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

function clearAdminSessionCookie() {
    return `${ADMIN_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

async function getAdminSession(request, env) {
    const token = getCookie(request, ADMIN_SESSION_COOKIE);

    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
        return null;
    }

    const tokenHash = await sha256(token);
    const adminEmail = normalizeEmail(env.ADMIN_EMAIL);

    if (!adminEmail) return null;

    return env.DB.prepare(`
        SELECT
            s.id AS session_id,
            s.user_id,
            s.expires_at,
            u.email,
            u.name
        FROM admin_sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND julianday(s.expires_at) > julianday('now')
        AND u.status = 'active'
        AND lower(u.email) = ?
        LIMIT 1
    `).bind(tokenHash, adminEmail).first();
}

async function adminLogin(request, env, origin) {
    if (
        !env.DB ||
        !env.ADMIN_EMAIL ||
        !env.ADMIN_PASSWORD_HASH
    ) {
        return json({
            success: false,
            error: "ADMIN_SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const userSession = await getSession(request, env);
    const adminEmail = normalizeEmail(env.ADMIN_EMAIL);

    if (!userSession || !adminEmail || userSession.email !== adminEmail) {
        return json({
            success: false,
            error: "ADMIN_USER_REQUIRED"
        }, 403, origin);
    }

    const contentType = request.headers.get("Content-Type") || "";

    if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
        return json({
            success: false,
            error: "UNSUPPORTED_CONTENT_TYPE"
        }, 415, origin);
    }

    let body;

    try {
        const raw = await request.text();

        if (raw.length > 2048) {
            return json({
                success: false,
                error: "REQUEST_TOO_LARGE"
            }, 413, origin);
        }

        body = JSON.parse(raw);
    } catch {
        return json({
            success: false,
            error: "INVALID_REQUEST_BODY"
        }, 400, origin);
    }

    const password = body?.password;

    if (
        typeof password !== "string" ||
        password.length < 1 ||
        password.length > 256
    ) {
        return json({
            success: false,
            error: "INVALID_CREDENTIALS"
        }, 400, origin);
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const limitKey = await sha256(`${adminEmail}:${ip}`);

    const limit = await env.DB.prepare(`
        SELECT attempts, locked_until
        FROM admin_login_limits
        WHERE key_hash = ?
        LIMIT 1
    `).bind(limitKey).first();

    if (
        limit?.locked_until &&
        new Date(limit.locked_until).getTime() > Date.now()
    ) {
        return json({
            success: false,
            error: "ADMIN_LOGIN_RATE_LIMITED"
        }, 429, origin);
    }

    let validPassword = false;

    try {
        validPassword = await verifyAdminPassword(
            password,
            env.ADMIN_PASSWORD_HASH
        );
    } catch {
        return json({
            success: false,
            error: "ADMIN_AUTH_CONFIGURATION_INVALID"
        }, 503, origin);
    }

    if (!validPassword) {
        await env.DB.prepare(`
            INSERT INTO admin_login_limits (
                key_hash,
                attempts,
                window_started_at,
                locked_until,
                updated_at
            )
            VALUES (
                ?,
                1,
                CURRENT_TIMESTAMP,
                NULL,
                CURRENT_TIMESTAMP
            )
            ON CONFLICT(key_hash) DO UPDATE SET
                attempts = CASE
                    WHEN julianday(window_started_at) <
                         julianday('now', '-15 minutes')
                    THEN 1
                    ELSE attempts + 1
                END,
                locked_until = CASE
                    WHEN julianday(window_started_at) <
                         julianday('now', '-15 minutes')
                    THEN NULL
                    WHEN attempts + 1 >= 5
                    THEN datetime('now', '+15 minutes')
                    ELSE locked_until
                END,
                window_started_at = CASE
                    WHEN julianday(window_started_at) <
                         julianday('now', '-15 minutes')
                    THEN CURRENT_TIMESTAMP
                    ELSE window_started_at
                END,
                updated_at = CURRENT_TIMESTAMP
        `).bind(limitKey).run();

        return json({
            success: false,
            error: "INVALID_ADMIN_PASSWORD"
        }, 401, origin);
    }

    await env.DB.prepare(`
        DELETE FROM admin_login_limits
        WHERE key_hash = ?
    `).bind(limitKey).run();

    const token = randomToken();
    const tokenHash = await sha256(token);
    const sessionId = randomId();

    await env.DB.prepare(`
        INSERT INTO admin_sessions (
            id,
            user_id,
            token_hash,
            expires_at
        )
        VALUES (
            ?,
            ?,
            ?,
            datetime('now', '+30 minutes')
        )
    `).bind(
        sessionId,
        userSession.user_id,
        tokenHash
    ).run();

    const response = json({
        success: true,
        admin: {
            email: adminEmail
        },
        expires_in: ADMIN_SESSION_SECONDS
    }, 200, origin);

    response.headers.append(
        "Set-Cookie",
        adminSessionCookie(token)
    );

    return response;
}

async function getAdminMe(request, env, origin) {
    if (!env.DB || !env.ADMIN_EMAIL) {
        return json({
            success: false,
            error: "ADMIN_SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const session = await getAdminSession(request, env);

    if (!session) {
        return json({
            success: false,
            error: "ADMIN_UNAUTHENTICATED"
        }, 401, origin);
    }

    return json({
        success: true,
        admin: {
            email: session.email,
            name: session.name
        },
        expires_at: session.expires_at
    }, 200, origin);
}

async function adminLogout(request, env, origin) {
    if (!env.DB) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const token = getCookie(request, ADMIN_SESSION_COOKIE);

    if (token && /^[a-f0-9]{64}$/.test(token)) {
        const tokenHash = await sha256(token);

        await env.DB.prepare(`
            UPDATE admin_sessions
            SET revoked_at = CURRENT_TIMESTAMP
            WHERE token_hash = ?
            AND revoked_at IS NULL
        `).bind(tokenHash).run();
    }

    const response = json({
        success: true,
        message: "ADMIN_LOGGED_OUT"
    }, 200, origin);

    response.headers.append(
        "Set-Cookie",
        clearAdminSessionCookie()
    );

    return response;
}



function validateProduct(body, partial = false) {
    const allowed = [
        "title", "description", "category",
        "price_amount", "currency", "is_free", "version"
    ];

    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "INVALID_PRODUCT_DATA" };
    }

    if (Object.keys(body).some(key => !allowed.includes(key))) {
        return { error: "INVALID_PRODUCT_FIELDS" };
    }

    const values = {};
    const limits = {
        title: 120,
        description: 5000,
        category: 80,
        currency: 3,
        version: 40
    };

    for (const key of ["title", "description", "category", "currency", "version"]) {
        if (partial && !(key in body)) continue;

        const value = body[key];
        if (typeof value !== "string") {
            return { error: "INVALID_" + key.toUpperCase() };
        }

        const trimmed = value.trim();

        if (
            (key !== "version" && !trimmed) ||
            trimmed.length > limits[key]
        ) {
            return { error: "INVALID_" + key.toUpperCase() };
        }

        values[key] = key === "currency"
            ? trimmed.toUpperCase()
            : trimmed;
    }

    if ("currency" in values && !/^[A-Z]{3}$/.test(values.currency)) {
        return { error: "INVALID_CURRENCY" };
    }

    if (!partial || "price_amount" in body) {
        const price = body.price_amount;

        if (!Number.isSafeInteger(price) || price < 0) {
            return { error: "INVALID_PRICE" };
        }

        values.price_amount = price;
    }

    if (!partial || "is_free" in body) {
        const free = body.is_free;

        if (
            typeof free !== "boolean" &&
            free !== 0 &&
            free !== 1
        ) {
            return { error: "INVALID_FREE_STATE" };
        }

        values.is_free = free === true || free === 1 ? 1 : 0;
    }

    if (
        values.is_free === 1 &&
        values.price_amount !== undefined &&
        values.price_amount !== 0
    ) {
        return { error: "FREE_PRODUCT_PRICE_MUST_BE_ZERO" };
    }

    if (
        values.is_free === 0 &&
        values.price_amount !== undefined &&
        values.price_amount === 0
    ) {
        return { error: "PAID_PRODUCT_PRICE_MUST_BE_POSITIVE" };
    }

    return { values };
}

async function requireAdmin(request, env, origin) {
    if (!env.DB || !env.ADMIN_EMAIL) {
        return {
            response: json({
                success: false,
                error: "ADMIN_SERVICE_NOT_CONFIGURED"
            }, 503, origin)
        };
    }

    const admin = await getAdminSession(request, env);

    if (!admin) {
        return {
            response: json({
                success: false,
                error: "ADMIN_UNAUTHENTICATED"
            }, 401, origin)
        };
    }

    return { admin };
}


async function getPublicProducts(request, env, origin) {
    if (!env.DB) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const url = new URL(request.url);
    const search = (url.searchParams.get("search") || "").trim().slice(0, 120);
    const category = (url.searchParams.get("category") || "").trim().slice(0, 80);

    let query = `
        SELECT
            id,
            title,
            description,
            category,
            price_amount,
            currency,
            is_free,
            version,
            created_at,
            updated_at
        FROM products
        WHERE status = 'published'
    `;

    const bindings = [];

    if (search) {
        query += " AND (title LIKE ? OR description LIKE ?)";
        bindings.push(`%${search}%`, `%${search}%`);
    }

    if (category) {
        query += " AND category = ?";
        bindings.push(category);
    }

    query += " ORDER BY created_at DESC LIMIT 100";

    const result = await env.DB.prepare(query)
        .bind(...bindings)
        .all();

    const categories = await env.DB.prepare(`
        SELECT DISTINCT category
        FROM products
        WHERE status = 'published'
        ORDER BY category ASC
    `).all();

    return json({
        success: true,
        products: result.results || [],
        categories: (categories.results || []).map(row => row.category)
    }, 200, origin);
}

async function getPublicProductDetails(request, env, origin, productId) {
    if (!env.DB) {
        return json({
            success: false,
            error: "SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const product = await env.DB.prepare(`
        SELECT
            id,
            title,
            description,
            category,
            price_amount,
            currency,
            is_free,
            version,
            created_at,
            updated_at
        FROM products
        WHERE id = ?
          AND status = 'published'
        LIMIT 1
    `).bind(productId).first();

    if (!product) {
        return json({
            success: false,
            error: "PRODUCT_NOT_AVAILABLE"
        }, 404, origin);
    }

    return json({
        success: true,
        product
    }, 200, origin);
}

async function getAdminProducts(request, env, origin) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const url = new URL(request.url);
    const search = (url.searchParams.get("search") || "").trim().slice(0, 120);
    const category = (url.searchParams.get("category") || "").trim().slice(0, 80);
    const status = (url.searchParams.get("status") || "").trim();

    if (status && !["draft", "published", "disabled"].includes(status)) {
        return json({
            success: false,
            error: "INVALID_STATUS"
        }, 400, origin);
    }

    let query = `
        SELECT
            p.id,
            p.title,
            p.description,
            p.category,
            p.price_amount,
            p.currency,
            p.is_free,
            p.version,
            p.status,
            p.created_at,
            p.updated_at,
            (
                SELECT COUNT(*)
                FROM orders o
                WHERE o.product_id = p.id
                  AND o.status = 'paid'
            ) AS sales,
            (
                SELECT COUNT(*)
                FROM orders o
                WHERE o.product_id = p.id
            ) AS order_count,
            (
                SELECT COUNT(*)
                FROM downloads d
                WHERE d.product_id = p.id
            ) AS download_count
        FROM products p
        WHERE 1 = 1
    `;

    const bindings = [];

    if (search) {
        query += " AND (p.title LIKE ? OR p.description LIKE ?)";
        bindings.push(`%${search}%`, `%${search}%`);
    }

    if (category) {
        query += " AND p.category = ?";
        bindings.push(category);
    }

    if (status) {
        query += " AND p.status = ?";
        bindings.push(status);
    }

    query += " ORDER BY p.created_at DESC LIMIT 200";

    const result = await env.DB.prepare(query)
        .bind(...bindings)
        .all();

    const categories = await env.DB.prepare(`
        SELECT DISTINCT category
        FROM products
        ORDER BY category ASC
    `).all();

    return json({
        success: true,
        products: result.results || [],
        categories: (categories.results || []).map(row => row.category)
    }, 200, origin);
}

async function createAdminProduct(request, env, origin) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const parsed = await readJson(request, 16384);

    if (parsed.error) {
        return json({
            success: false,
            error: parsed.error
        }, parsed.status, origin);
    }

    const validated = validateProduct(parsed.body);

    if (validated.error) {
        return json({
            success: false,
            error: validated.error
        }, 400, origin);
    }

    const p = validated.values;
    const id = randomId();

    await env.DB.prepare(`
        INSERT INTO products (
            id,
            title,
            description,
            category,
            price_amount,
            currency,
            is_free,
            version,
            status
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft')
    `).bind(
        id,
        p.title,
        p.description,
        p.category,
        p.price_amount,
        p.currency,
        p.is_free,
        p.version
    ).run();

    return json({
        success: true,
        product_id: id,
        status: "draft"
    }, 201, origin);
}

async function updateAdminProduct(request, env, origin, id) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const parsed = await readJson(request, 16384);

    if (parsed.error) {
        return json({
            success: false,
            error: parsed.error
        }, parsed.status, origin);
    }

    const validated = validateProduct(parsed.body, true);

    if (validated.error) {
        return json({
            success: false,
            error: validated.error
        }, 400, origin);
    }

    const values = validated.values;
    const keys = Object.keys(values);

    if (!keys.length) {
        return json({
            success: false,
            error: "EMPTY_UPDATE"
        }, 400, origin);
    }

    const existing = await env.DB.prepare(`
        SELECT
            title, description, category,
            price_amount, currency, is_free, version
        FROM products
        WHERE id = ?
        LIMIT 1
    `).bind(id).first();

    if (!existing) {
        return json({
            success: false,
            error: "PRODUCT_NOT_FOUND"
        }, 404, origin);
    }

    const merged = validateProduct({
        ...existing,
        ...values
    });

    if (merged.error) {
        return json({
            success: false,
            error: merged.error
        }, 400, origin);
    }

    const assignments = keys.map(key => `${key} = ?`).join(", ");
    const bindings = keys.map(key => values[key]);

    await env.DB.prepare(`
        UPDATE products
        SET ${assignments}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `).bind(...bindings, id).run();

    return json({
        success: true,
        product_id: id
    }, 200, origin);
}

async function changeAdminProductStatus(request, env, origin, id, status) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const result = await env.DB.prepare(`
        UPDATE products
        SET status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `).bind(status, id).run();

    if (!result.meta || result.meta.changes === 0) {
        return json({
            success: false,
            error: "PRODUCT_NOT_FOUND"
        }, 404, origin);
    }

    return json({
        success: true,
        product_id: id,
        status
    }, 200, origin);
}

async function deleteAdminProduct(request, env, origin, id) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const product = await env.DB.prepare(`
        SELECT id FROM products WHERE id = ? LIMIT 1
    `).bind(id).first();

    if (!product) {
        return json({
            success: false,
            error: "PRODUCT_NOT_FOUND"
        }, 404, origin);
    }

    const history = await env.DB.prepare(`
        SELECT
            (SELECT COUNT(*) FROM orders WHERE product_id = ?) AS orders,
            (SELECT COUNT(*) FROM downloads WHERE product_id = ?) AS downloads
    `).bind(id, id).first();

    if (
        Number(history?.orders || 0) > 0 ||
        Number(history?.downloads || 0) > 0
    ) {
        return json({
            success: false,
            error: "PRODUCT_HAS_HISTORY",
            message: "این محصول سابقه سفارش یا دانلود دارد؛ آن را غیرفعال کنید."
        }, 409, origin);
    }

    await env.DB.prepare(`
        DELETE FROM products WHERE id = ?
    `).bind(id).run();

    return json({
        success: true,
        deleted: true,
        product_id: id
    }, 200, origin);
}


// ============================================
// PHASE 3 - ORDERS AND PAYMENTS
// ============================================


async function readJsonBodyLimited(request, maxBytes) {
    const lengthHeader = request.headers.get("Content-Length");

    if (lengthHeader !== null) {
        const length = Number(lengthHeader);

        if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) {
            return { error: "REQUEST_TOO_LARGE", status: 413 };
        }
    }

    if (!request.body) {
        return { error: "INVALID_JSON", status: 400 };
    }

    const reader = request.body.getReader();
    const chunks = [];
    let total = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            total += value.byteLength;

            if (total > maxBytes) {
                await reader.cancel();
                return { error: "REQUEST_TOO_LARGE", status: 413 };
            }

            chunks.push(value);
        }

        const bytes = new Uint8Array(total);
        let offset = 0;

        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }

        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const body = JSON.parse(text);

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return { error: "INVALID_JSON", status: 400 };
        }

        return { body };
    } catch {
        return { error: "INVALID_JSON", status: 400 };
    } finally {
        reader.releaseLock();
    }
}

async function readOrderBody(request) {
    if (!/^application\/json(?:\s*;|\s*$)/i.test(
        request.headers.get("Content-Type") || ""
    )) {
        return { error: "UNSUPPORTED_CONTENT_TYPE", status: 415 };
    }

    return await readJsonBodyLimited(request, 4096);
}

async function expirePendingOrders(db) {
    const result = await db.prepare(`
        UPDATE orders
        SET status = 'cancelled',
            cancelled_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE status = 'pending_payment'
          AND expires_at IS NOT NULL
          AND datetime(expires_at) <= CURRENT_TIMESTAMP
    `).run();

    return Number(result.meta?.changes || 0);
}

async function createOrder(request, env, origin) {
    if (!env.DB) {
        return json({ success: false, error: "SERVICE_NOT_CONFIGURED" }, 503, origin);
    }

    const user = await getSession(request, env);
    if (!user) {
        return json({ success: false, error: "UNAUTHENTICATED" }, 401, origin);
    }

    const parsed = await readOrderBody(request);
    if (parsed.error) {
        return json({ success: false, error: parsed.error }, parsed.status, origin);
    }

    const productId = parsed.body.product_id;
    if (typeof productId !== "string" || !/^[a-f0-9-]{36}$/i.test(productId)) {
        return json({ success: false, error: "INVALID_PRODUCT_ID" }, 400, origin);
    }

    const product = await env.DB.prepare(`
        SELECT id, title, price_amount, currency, is_free
        FROM products
        WHERE id = ? AND status = 'published'
        LIMIT 1
    `).bind(productId).first();

    if (!product) {
        return json({ success: false, error: "PRODUCT_NOT_AVAILABLE" }, 404, origin);
    }

    const orderId = randomId();
    const isFree = Number(product.is_free) === 1;
    const status = isFree ? "paid" : "pending_payment";

    const statements = [
        env.DB.prepare(`
            INSERT INTO orders (
                id, user_id, product_id, product_title,
                amount, currency, status, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?,
                CASE WHEN ? = 1 THEN NULL
                     ELSE datetime('now', '+24 hours')
                END
            )
        `).bind(
            orderId,
            user.user_id,
            product.id,
            product.title,
            Number(product.price_amount),
            product.currency,
            status,
            isFree ? 1 : 0
        )
    ];

    if (isFree) {
        statements.push(env.DB.prepare(`
            INSERT INTO downloads (
                id, order_id, user_id, product_id
            ) VALUES (?, ?, ?, ?)
        `).bind(randomId(), orderId, user.user_id, product.id));
    }

    await env.DB.batch(statements);

    const createdOrder = await env.DB.prepare(`
        SELECT expires_at
        FROM orders
        WHERE id = ?
        LIMIT 1
    `).bind(orderId).first();

    return json({
        success: true,
        order_id: orderId,
        status,
        amount: Number(product.price_amount),
        currency: product.currency,
        expires_at: createdOrder?.expires_at ?? null
    }, 201, origin);
}

async function getUserOrders(request, env, origin) {
    if (!env.DB) {
        return json({ success: false, error: "SERVICE_NOT_CONFIGURED" }, 503, origin);
    }

    const user = await getSession(request, env);
    if (!user) {
        return json({ success: false, error: "UNAUTHENTICATED" }, 401, origin);
    }

    const result = await env.DB.prepare(`
        SELECT
            o.id, o.product_id, o.product_title, o.amount,
            o.currency, o.status, o.created_at, o.updated_at, o.expires_at,
            p.status AS payment_status,
            p.tracking_code, p.card_last_four, p.paid_at,
            d.download_count, d.last_download_at
        FROM orders o
        LEFT JOIN payments p ON p.order_id = o.id
        LEFT JOIN downloads d ON d.order_id = o.id
        WHERE o.user_id = ?
        ORDER BY o.created_at DESC
        LIMIT 100
    `).bind(user.user_id).all();

    return json({
        success: true,
        orders: result.results || []
    }, 200, origin);
}


async function readPaymentForm(request) {
    const contentType = request.headers.get("Content-Type") || "";

    if (!/^multipart\/form-data\s*;/i.test(contentType)) {
        return { error: "UNSUPPORTED_CONTENT_TYPE", status: 415 };
    }

    const maxRequestSize = 5 * 1024 * 1024 + 65536;
    const lengthHeader = request.headers.get("Content-Length");

    if (lengthHeader !== null) {
        const length = Number(lengthHeader);

        if (
            !Number.isSafeInteger(length) ||
            length < 1 ||
            length > maxRequestSize
        ) {
            return { error: "REQUEST_TOO_LARGE", status: 413 };
        }
    }

    if (!request.body) {
        return { error: "INVALID_MULTIPART", status: 400 };
    }

    let form;

    try {
        const reader = request.body.getReader();
        const chunks = [];
        let totalSize = 0;

        while (true) {
            const { done, value } = await reader.read();

            if (done) break;

            totalSize += value.byteLength;

            if (totalSize > maxRequestSize) {
                await reader.cancel();
                return { error: "REQUEST_TOO_LARGE", status: 413 };
            }

            chunks.push(value);
        }

        if (totalSize < 1) {
            return { error: "INVALID_MULTIPART", status: 400 };
        }

        const bodyBytes = new Uint8Array(totalSize);
        let offset = 0;

        for (const chunk of chunks) {
            bodyBytes.set(chunk, offset);
            offset += chunk.byteLength;
        }

        const headers = new Headers(request.headers);
        headers.delete("Content-Length");

        const boundedRequest = new Request(request.url, {
            method: "POST",
            headers,
            body: bodyBytes
        });

        form = await boundedRequest.formData();
    } catch {
        return { error: "INVALID_MULTIPART", status: 400 };
    }

    const trackingValues = form.getAll("tracking_code");
    const cardValues = form.getAll("card_last_four");
    const paidValues = form.getAll("paid_at");
    const receiptValues = form.getAll("receipt");

    if (
        trackingValues.length !== 1 ||
        cardValues.length !== 1 ||
        paidValues.length > 1 ||
        receiptValues.length !== 1
    ) {
        return { error: "INVALID_PAYMENT_FIELDS", status: 400 };
    }

    const trackingCode = trackingValues[0];
    const cardLastFour = cardValues[0];
    const paidAt = paidValues.length ? paidValues[0] : null;
    const file = receiptValues[0];

    if (
        typeof trackingCode !== "string" ||
        trackingCode.trim().length < 3 ||
        trackingCode.trim().length > 64
    ) {
        return { error: "INVALID_TRACKING_CODE", status: 400 };
    }

    if (
        typeof cardLastFour !== "string" ||
        !/^\d{4}$/.test(cardLastFour)
    ) {
        return { error: "INVALID_CARD_LAST_FOUR", status: 400 };
    }

    if (
        paidAt !== null &&
        (
            typeof paidAt !== "string" ||
            !Number.isFinite(Date.parse(paidAt))
        )
    ) {
        return { error: "INVALID_PAID_AT", status: 400 };
    }

    if (
        !file ||
        typeof file.arrayBuffer !== "function" ||
        typeof file.size !== "number" ||
        file.size < 1
    ) {
        return { error: "RECEIPT_REQUIRED", status: 400 };
    }

    if (file.size > 5 * 1024 * 1024) {
        return { error: "RECEIPT_TOO_LARGE", status: 413 };
    }

    const bytes = new Uint8Array(await file.arrayBuffer());

    if (bytes.byteLength !== file.size) {
        return { error: "INVALID_RECEIPT", status: 400 };
    }

    const starts = (...values) =>
        values.every((value, index) => bytes[index] === value);

    let detectedType = null;

    if (
        starts(0xFF, 0xD8, 0xFF)
    ) {
        detectedType = "image/jpeg";
    } else if (
        starts(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
    ) {
        detectedType = "image/png";
    } else if (
        bytes.length >= 12 &&
        String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
        String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    ) {
        detectedType = "image/webp";
    } else if (
        bytes.length >= 5 &&
        String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-"
    ) {
        detectedType = "application/pdf";
    }

    if (!detectedType) {
        return { error: "INVALID_RECEIPT_TYPE", status: 415 };
    }

    const suppliedType = String(file.type || "")
        .split(";")[0]
        .trim()
        .toLowerCase();

    if (suppliedType && suppliedType !== detectedType) {
        return { error: "RECEIPT_TYPE_MISMATCH", status: 400 };
    }

    const fileName = String(file.name || "receipt")
        .replace(/[\\\/\r\n"]/g, "_")
        .slice(0, 120) || "receipt";

    return {
        body: {
            trackingCode: trackingCode.trim(),
            cardLastFour,
            paidAt,
            bytes,
            contentType: detectedType,
            fileName
        }
    };
}

async function submitOrderPayment(request, env, origin, orderId) {
    if (!env.DB) {
        return json({ success: false, error: "SERVICE_NOT_CONFIGURED" }, 503, origin);
    }

    const user = await getSession(request, env);

    if (!user) {
        return json({ success: false, error: "UNAUTHENTICATED" }, 401, origin);
    }

    await expirePendingOrders(env.DB);

    const parsed = await readPaymentForm(request);

    if (parsed.error) {
        return json(
            { success: false, error: parsed.error },
            parsed.status,
            origin
        );
    }

    const payment = parsed.body;

    const settings = await env.DB.prepare(
        "SELECT enabled FROM payment_settings WHERE id = 1"
    ).first();

    if (!settings || Number(settings.enabled) !== 1) {
        return json(
            { success: false, error: "PAYMENT_METHOD_UNAVAILABLE" },
            503,
            origin
        );
    }

    const order = await env.DB.prepare(`
        SELECT id, amount, currency
        FROM orders
        WHERE id = ?
          AND user_id = ?
          AND status = 'pending_payment'
          AND expires_at IS NOT NULL
          AND datetime(expires_at) > CURRENT_TIMESTAMP
        LIMIT 1
    `).bind(orderId, user.user_id).first();

    if (!order) {
        return json(
            { success: false, error: "ORDER_NOT_PAYABLE" },
            409,
            origin
        );
    }

    const paymentId = randomId();
    const objectKey = `receipts/${orderId}/${paymentId}`;
    let uploaded = false;

    try {
        await putObject(
            env,
            objectKey,
            payment.bytes,
            payment.contentType
        );

        uploaded = true;

        const results = await env.DB.batch([
            env.DB.prepare(`
                UPDATE orders
                SET status = 'pending_review',
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                  AND user_id = ?
                  AND status = 'pending_payment'
                  AND expires_at IS NOT NULL
                  AND datetime(expires_at) > CURRENT_TIMESTAMP
                  AND NOT EXISTS (
                      SELECT 1 FROM payments WHERE order_id = ?
                  )
            `).bind(orderId, user.user_id, orderId),

            env.DB.prepare(`
                INSERT INTO payments (
                    id, order_id, tracking_code,
                    card_last_four, paid_at, status,
                    amount, receipt_key, receipt_file_name,
                    receipt_content_type, receipt_file_size
                )
                SELECT ?, ?, ?, ?, ?, 'pending',
                       ?, ?, ?, ?, ?
                WHERE EXISTS (
                    SELECT 1 FROM orders
                    WHERE id = ?
                      AND user_id = ?
                      AND status = 'pending_review'
                )
                AND NOT EXISTS (
                    SELECT 1 FROM payments WHERE order_id = ?
                )
            `).bind(
                paymentId,
                orderId,
                payment.trackingCode,
                payment.cardLastFour,
                payment.paidAt,
                Number(order.amount),
                objectKey,
                payment.fileName,
                payment.contentType,
                payment.bytes.byteLength,
                orderId,
                user.user_id,
                orderId
            )
        ]);

        if (
            Number(results?.[0]?.meta?.changes || 0) !== 1 ||
            Number(results?.[1]?.meta?.changes || 0) !== 1
        ) {
            try {
                await deleteObject(env, objectKey);
                uploaded = false;
            } catch (cleanupError) {
                console.error(
                    "PAYMENT_RECEIPT_CLEANUP_FAILED",
                    cleanupError?.message || "UNKNOWN_ERROR"
                );
                throw new Error("PAYMENT_RECEIPT_CLEANUP_FAILED");
            }

            return json(
                { success: false, error: "ORDER_NOT_PAYABLE" },
                409,
                origin
            );
        }

        return json({
            success: true,
            message: "PAYMENT_SUBMITTED",
            payment_id: paymentId,
            status: "pending_review"
        }, 201, origin);

    } catch (error) {
        if (uploaded) {
            try {
                await deleteObject(env, objectKey);
                uploaded = false;
            } catch (cleanupError) {
                console.error(
                    "PAYMENT_RECEIPT_CLEANUP_FAILED",
                    cleanupError?.message || "UNKNOWN_ERROR"
                );
                throw new Error("PAYMENT_RECEIPT_CLEANUP_FAILED");
            }
        }

        throw error;
    }
}

async function getAdminOrders(request, env, origin) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const url = new URL(request.url);
    const status = (url.searchParams.get("status") || "").trim();

    const allowed = [
        "pending_payment", "pending_review",
        "paid", "rejected", "cancelled"
    ];

    if (status && !allowed.includes(status)) {
        return json({ success: false, error: "INVALID_STATUS" }, 400, origin);
    }

    const query = `
        SELECT
            o.id, o.user_id, u.email, u.name,
            o.product_id, o.product_title, o.amount,
            o.currency, o.status, o.created_at, o.updated_at,
            p.id AS payment_id, p.tracking_code,
            p.card_last_four, p.paid_at,
            p.status AS payment_status,
            p.admin_note, p.reviewed_at
        FROM orders o
        INNER JOIN users u ON u.id = o.user_id
        LEFT JOIN payments p ON p.order_id = o.id
        ${status ? "WHERE o.status = ?" : ""}
        ORDER BY
            CASE WHEN o.status = 'pending_review' THEN 0 ELSE 1 END,
            o.created_at DESC
        LIMIT 200
    `;

    const result = status
        ? await env.DB.prepare(query).bind(status).all()
        : await env.DB.prepare(query).all();

    return json({
        success: true,
        orders: result.results || []
    }, 200, origin);
}

async function getAdminOrderDetails(request, env, origin, orderId) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const order = await env.DB.prepare(`
        SELECT
            o.id, o.user_id, u.email, u.name,
            o.product_id, o.product_title, o.amount,
            o.currency, o.status, o.created_at, o.updated_at,
            p.id AS payment_id, p.tracking_code,
            p.card_last_four, p.paid_at,
            p.status AS payment_status,
            p.admin_note, p.reviewed_at,
            p.receipt_file_name, p.receipt_content_type,
            p.receipt_file_size,
            d.download_count, d.last_download_at
        FROM orders o
        INNER JOIN users u ON u.id = o.user_id
        LEFT JOIN payments p ON p.order_id = o.id
        LEFT JOIN downloads d ON d.order_id = o.id
        WHERE o.id = ?
        LIMIT 1
    `).bind(orderId).first();

    if (!order) {
        return json({ success: false, error: "ORDER_NOT_FOUND" }, 404, origin);
    }

    return json({ success: true, order }, 200, origin);
}

async function reviewAdminOrder(request, env, origin, orderId, decision) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const parsed = await readOrderBody(request);
    if (parsed.error) {
        return json({ success: false, error: parsed.error }, parsed.status, origin);
    }

    const note = parsed.body.admin_note ?? null;
    if (note !== null && (typeof note !== "string" || note.length > 500)) {
        return json({ success: false, error: "INVALID_ADMIN_NOTE" }, 400, origin);
    }

    const paymentStatus = decision === "approve" ? "approved" : "rejected";
    const orderStatus = decision === "approve" ? "paid" : "rejected";

    const statements = [
        env.DB.prepare(`
            UPDATE payments
            SET status = ?,
                admin_note = ?,
                reviewed_at = CURRENT_TIMESTAMP
            WHERE order_id = ?
              AND status = 'pending'
              AND EXISTS (
                  SELECT 1 FROM orders
                  WHERE id = ? AND status = 'pending_review'
              )
        `).bind(paymentStatus, note, orderId, orderId),

        env.DB.prepare(`
            UPDATE orders
            SET status = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
              AND status = 'pending_review'
              AND EXISTS (
                  SELECT 1 FROM payments
                  WHERE order_id = ? AND status = ?
              )
        `).bind(orderStatus, orderId, orderId, paymentStatus)
    ];

    if (decision === "approve") {
        statements.push(env.DB.prepare(`
            INSERT INTO downloads (
                id, order_id, user_id, product_id
            )
            SELECT ?, id, user_id, product_id
            FROM orders
            WHERE id = ? AND status = 'paid'
            ON CONFLICT(order_id) DO NOTHING
        `).bind(randomId(), orderId));
    }

    const results = await env.DB.batch(statements);

    if (
        Number(results?.[0]?.meta?.changes || 0) !== 1 ||
        Number(results?.[1]?.meta?.changes || 0) !== 1
    ) {
        return json({
            success: false,
            error: "ORDER_NOT_REVIEWABLE"
        }, 409, origin);
    }

    return json({
        success: true,
        order_id: orderId,
        status: orderStatus,
        payment_status: paymentStatus
    }, 200, origin);
}



async function getPublicPaymentSettings(request, env, origin) {
    if (!env.DB) {
        return json({
            success: false,
            error: "DATABASE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const settings = await env.DB.prepare(`
        SELECT card_number, card_holder, instructions, enabled
        FROM payment_settings
        WHERE id = 1
    `).first();

    if (!settings) {
        return json({
            success: true,
            settings: {
                enabled: false,
                card_number: null,
                card_holder: null,
                instructions: ""
            }
        }, 200, origin);
    }

    return json({
        success: true,
        settings: {
            enabled: Boolean(settings.enabled),
            card_number: settings.enabled ? settings.card_number : null,
            card_holder: settings.enabled ? settings.card_holder : null,
            instructions: settings.enabled ? settings.instructions : ""
        }
    }, 200, origin);
}

async function getAdminPaymentSettings(request, env, origin) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const settings = await env.DB.prepare(`
        SELECT card_number, card_holder, instructions, enabled, updated_at
        FROM payment_settings
        WHERE id = 1
    `).first();

    return json({
        success: true,
        settings: settings ? {
            card_number: settings.card_number,
            card_holder: settings.card_holder,
            instructions: settings.instructions,
            enabled: Boolean(settings.enabled),
            updated_at: settings.updated_at
        } : null
    }, 200, origin);
}

async function updateAdminPaymentSettings(request, env, origin) {
    const auth = await requireAdmin(request, env, origin);
    if (auth.response) return auth.response;

    const contentType = request.headers.get("content-type") || "";

    if (!contentType.toLowerCase().includes("application/json")) {
        return json({
            success: false,
            error: "INVALID_CONTENT_TYPE"
        }, 415, origin);
    }

    const parsed = await readJsonBodyLimited(request, 8192);

    if (parsed.error) {
        return json({
            success: false,
            error: parsed.error
        }, parsed.status, origin);
    }

    const body = parsed.body;

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body)
    ) {
        return json({
            success: false,
            error: "INVALID_SETTINGS"
        }, 400, origin);
    }

    const allowedKeys = [
        "card_number",
        "card_holder",
        "instructions",
        "enabled"
    ];

    if (Object.keys(body).some(key => !allowedKeys.includes(key))) {
        return json({
            success: false,
            error: "UNKNOWN_SETTINGS_FIELD"
        }, 400, origin);
    }

    if (
        typeof body.card_number !== "string" ||
        typeof body.card_holder !== "string" ||
        typeof body.instructions !== "string" ||
        typeof body.enabled !== "boolean"
    ) {
        return json({
            success: false,
            error: "INVALID_SETTINGS"
        }, 400, origin);
    }

    const cardNumber = body.card_number.replace(/[\s-]/g, "");

    if (!/^\d{16}$/.test(cardNumber)) {
        return json({
            success: false,
            error: "INVALID_CARD_NUMBER"
        }, 400, origin);
    }

    const cardHolder = body.card_holder.trim();
    const instructions = body.instructions.trim();

    if (
        cardHolder.length < 2 ||
        cardHolder.length > 100
    ) {
        return json({
            success: false,
            error: "INVALID_CARD_HOLDER"
        }, 400, origin);
    }

    if (instructions.length > 2000) {
        return json({
            success: false,
            error: "INSTRUCTIONS_TOO_LONG"
        }, 400, origin);
    }

    await env.DB.prepare(`
        INSERT INTO payment_settings (
            id,
            card_number,
            card_holder,
            instructions,
            enabled,
            updated_at
        )
        VALUES (1, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
            card_number = excluded.card_number,
            card_holder = excluded.card_holder,
            instructions = excluded.instructions,
            enabled = excluded.enabled,
            updated_at = CURRENT_TIMESTAMP
    `).bind(
        cardNumber,
        cardHolder,
        instructions,
        body.enabled ? 1 : 0
    ).run();

    return json({
        success: true,
        settings: {
            card_number: cardNumber,
            card_holder: cardHolder,
            instructions,
            enabled: body.enabled
        }
    }, 200, origin);
}


async function getOrderReceipt(request, env, origin, orderId, isAdmin = false) {
    if (isAdmin) {
        const auth = await requireAdmin(request, env, origin);
        if (auth.response) return auth.response;
    } else {
        const session = await getSession(request, env);

        if (!session) {
            return json({
                success: false,
                error: "UNAUTHENTICATED"
            }, 401, origin);
        }

        var userId = session.user_id;
    }

    let query = `
        SELECT
            o.id,
            o.user_id,
            p.receipt_key,
            p.receipt_file_name,
            p.receipt_content_type,
            p.receipt_file_size
        FROM orders o
        INNER JOIN payments p ON p.order_id = o.id
        WHERE o.id = ?
          AND p.receipt_key IS NOT NULL
    `;

    const bindings = [orderId];

    if (!isAdmin) {
        query += " AND o.user_id = ?";
        bindings.push(userId);
    }

    query += " ORDER BY p.created_at DESC LIMIT 1";

    const receipt = await env.DB.prepare(query)
        .bind(...bindings)
        .first();

    if (!receipt) {
        return json({
            success: false,
            error: "RECEIPT_NOT_FOUND"
        }, 404, origin);
    }

    const stored = await getObject(env, receipt.receipt_key);

    if (!stored || !stored.body) {
        return json({
            success: false,
            error: "RECEIPT_FILE_NOT_FOUND"
        }, 404, origin);
    }

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp",
        "application/pdf"
    ];

    const contentType = allowedTypes.includes(receipt.receipt_content_type)
        ? receipt.receipt_content_type
        : "application/octet-stream";

    const safeName = String(receipt.receipt_file_name || "receipt")
        .replace(/[\\\/\r\n"]/g, "_")
        .replace(/[^\x20-\x7E]/g, "_")
        .slice(0, 150) || "receipt";

    const headers = new Headers({
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${safeName}"`,
        "Cache-Control": "private, no-store, max-age=0",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox"
    });

    if (origin === APP_ORIGIN) {
        headers.set("Access-Control-Allow-Origin", APP_ORIGIN);
        headers.set("Access-Control-Allow-Credentials", "true");
        headers.set("Vary", "Origin");
    }

    return new Response(stored.body, {
        status: 200,
        headers
    });
}

async function getAdminDashboard(request, env, origin) {
    if (!env.DB || !env.ADMIN_EMAIL) {
        return json({
            success: false,
            error: "ADMIN_SERVICE_NOT_CONFIGURED"
        }, 503, origin);
    }

    const admin = await getAdminSession(request, env);

    if (!admin) {
        return json({
            success: false,
            error: "ADMIN_UNAUTHENTICATED"
        }, 401, origin);
    }

    const db = env.DB;

    const [
        users,
        products,
        orders,
        revenue,
        sales,
        pending,
        recentProducts,
        recentUsers
    ] = await Promise.all([
        db.prepare(`
            SELECT COUNT(*) AS total
            FROM users
            WHERE status = 'active'
        `).first(),

        db.prepare(`
            SELECT COUNT(*) AS total
            FROM products
            WHERE status = 'published'
        `).first(),

        db.prepare(`
            SELECT COUNT(*) AS total
            FROM orders
            WHERE date(created_at) = date('now')
        `).first(),

        db.prepare(`
            SELECT o.currency, SUM(o.amount) AS total
            FROM orders o
            INNER JOIN payments p ON p.order_id = o.id
            WHERE o.status = 'paid'
              AND p.status = 'approved'
              AND date(COALESCE(p.paid_at, p.created_at)) = date('now')
            GROUP BY o.currency
        `).all(),

        db.prepare(`
            SELECT
                date(COALESCE(p.paid_at, p.created_at)) AS day,
                o.currency,
                SUM(o.amount) AS total
            FROM orders o
            INNER JOIN payments p ON p.order_id = o.id
            WHERE o.status = 'paid'
              AND p.status = 'approved'
              AND date(COALESCE(p.paid_at, p.created_at))
                    BETWEEN date('now', '-6 days') AND date('now')
            GROUP BY day, o.currency
            ORDER BY day ASC
        `).all(),

        db.prepare(`
            SELECT
                o.id,
                o.product_title,
                o.amount,
                o.currency,
                o.created_at,
                u.name AS user_name,
                u.email AS user_email,
                p.card_last_four,
                p.tracking_code,
                p.created_at AS payment_created_at
            FROM orders o
            INNER JOIN users u ON u.id = o.user_id
            INNER JOIN payments p ON p.order_id = o.id
            WHERE o.status = 'pending_review'
              AND p.status = 'pending'
            ORDER BY p.created_at DESC
            LIMIT 10
        `).all(),

        db.prepare(`
            SELECT
                p.id,
                p.title,
                p.category,
                p.price_amount,
                p.currency,
                p.status,
                p.created_at,
                (
                    SELECT COUNT(*)
                    FROM orders o
                    WHERE o.product_id = p.id
                      AND o.status = 'paid'
                ) AS sales
            FROM products p
            ORDER BY p.created_at DESC
            LIMIT 10
        `).all(),

        db.prepare(`
            SELECT
                u.id,
                u.name,
                u.email,
                u.status,
                u.created_at,
                COUNT(
                    CASE WHEN o.status = 'paid' THEN 1 END
                ) AS purchase_count
            FROM users u
            LEFT JOIN orders o ON o.user_id = u.id
            GROUP BY u.id
            ORDER BY u.created_at DESC
            LIMIT 10
        `).all()
    ]);

    return json({
        success: true,
        timezone: "UTC",
        admin: {
            name: admin.name,
            email: admin.email
        },
        stats: {
            active_users: users?.total || 0,
            published_products: products?.total || 0,
            orders_today: orders?.total || 0,
            revenue_today: revenue.results || []
        },
        sales_by_day: sales.results || [],
        pending_orders: pending.results || [],
        recent_products: recentProducts.results || [],
        recent_users: recentUsers.results || [],
        generated_at: new Date().toISOString()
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

        if (
            ["POST", "PATCH", "DELETE"].includes(request.method) &&
            origin !== APP_ORIGIN
        ) {
            return json({
                success: false,
                error: "ORIGIN_REQUIRED"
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
                    "Access-Control-Allow-Credentials": "true",
                    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type",
                    "Access-Control-Max-Age": "86400",
                    "Vary": "Origin"
                }
            });
        }

        try {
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
                return await requestOtp(request, env, origin);
            }

            if (
                request.method === "POST" &&
                url.pathname === "/api/auth/verify-code"
            ) {
                return await verifyOtp(request, env, origin);
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/auth/me"
            ) {
                return await getCurrentUser(request, env, origin);
            }

            if (
                request.method === "POST" &&
                url.pathname === "/api/auth/logout"
            ) {
                return await logout(request, env, origin);
            }


            if (
                request.method === "GET" &&
                url.pathname === "/api/payment-settings"
            ) {
                return await getPublicPaymentSettings(request, env, origin);
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/admin/payment-settings"
            ) {
                return await getAdminPaymentSettings(request, env, origin);
            }

            if (
                request.method === "PUT" &&
                url.pathname === "/api/admin/payment-settings"
            ) {
                return await updateAdminPaymentSettings(request, env, origin);
            }

            if (
                request.method === "POST" &&
                url.pathname === "/api/admin/login"
            ) {
                return await adminLogin(request, env, origin);
            }


            if (
                request.method === "GET" &&
                url.pathname === "/api/products"
            ) {
                return await getPublicProducts(request, env, origin);
            }

            const publicProductMatch = url.pathname.match(
                /^\/api\/products\/([a-f0-9-]{36})$/i
            );

            if (publicProductMatch && request.method === "GET") {
                return await getPublicProductDetails(
                    request,
                    env,
                    origin,
                    publicProductMatch[1]
                );
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/admin/products"
            ) {
                return await getAdminProducts(request, env, origin);
            }

            if (
                request.method === "POST" &&
                url.pathname === "/api/admin/products"
            ) {
                return await createAdminProduct(request, env, origin);
            }

            const productMatch = url.pathname.match(
                /^\/api\/admin\/products\/([a-f0-9-]{36})$/
            );

            if (productMatch && request.method === "PATCH") {
                return await updateAdminProduct(
                    request, env, origin, productMatch[1]
                );
            }

            if (productMatch && request.method === "DELETE") {
                return await deleteAdminProduct(
                    request, env, origin, productMatch[1]
                );
            }

            const productActionMatch = url.pathname.match(
                /^\/api\/admin\/products\/([a-f0-9-]{36})\/(publish|disable)$/
            );

            if (productActionMatch && request.method === "POST") {
                return await changeAdminProductStatus(
                    request,
                    env,
                    origin,
                    productActionMatch[1],
                    productActionMatch[2] === "publish" ? "published" : "disabled"
                );
            }


            if (
                request.method === "POST" &&
                url.pathname === "/api/orders"
            ) {
                return await createOrder(request, env, origin);
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/orders"
            ) {
                return await getUserOrders(request, env, origin);
            }

            const userPaymentMatch = url.pathname.match(
                /^\/api\/orders\/([a-f0-9-]{36})\/payment$/
            );

            if (userPaymentMatch && request.method === "POST") {
                return await submitOrderPayment(
                    request, env, origin, userPaymentMatch[1]
                );
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/admin/orders"
            ) {
                return await getAdminOrders(request, env, origin);
            }

            const adminOrderActionMatch = url.pathname.match(
                /^\/api\/admin\/orders\/([a-f0-9-]{36})\/(approve|reject)$/
            );

            if (adminOrderActionMatch && request.method === "POST") {
                return await reviewAdminOrder(
                    request,
                    env,
                    origin,
                    adminOrderActionMatch[1],
                    adminOrderActionMatch[2]
                );
            }

            const adminOrderMatch = url.pathname.match(
                /^\/api\/admin\/orders\/([a-f0-9-]{36})$/
            );

            if (adminOrderMatch && request.method === "GET") {
                return await getAdminOrderDetails(
                    request, env, origin, adminOrderMatch[1]
                );
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/admin/dashboard"
            ) {
                return await getAdminDashboard(request, env, origin);
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/admin/me"
            ) {
                return await getAdminMe(request, env, origin);
            }

            if (
                request.method === "POST" &&
                url.pathname === "/api/admin/logout"
            ) {
                return await adminLogout(request, env, origin);
            }


            // PHASE4_STORAGE_ROUTES

            const adminFileMatch = url.pathname.match(
                /^\/api\/admin\/products\/([^/]+)\/file$/
            );

            if (
                adminFileMatch &&
                ["GET", "POST", "DELETE"].includes(request.method)
            ) {
                const auth = await requireAdmin(request, env, origin);
                if (auth.response) return auth.response;

                const productId = decodeURIComponent(adminFileMatch[1]);

                const product = await env.DB.prepare(
                    "SELECT id, file_key FROM products WHERE id = ?"
                ).bind(productId).first();

                if (!product) {
                    return json({ success: false, error: "PRODUCT_NOT_FOUND" }, 404, origin);
                }

                if (request.method === "GET") {
                    const file = await env.DB.prepare(
                        "SELECT file_name, content_type, file_size, created_at " +
                        "FROM product_files WHERE product_id = ?"
                    ).bind(productId).first();

                    return json({ success: true, file: file || null }, 200, origin);
                }

                if (request.method === "DELETE") {
                    if (product.file_key) {
                        await deleteObject(env, product.file_key);
                    }

                    await env.DB.batch([
                        env.DB.prepare(
                            "UPDATE products SET file_key = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
                        ).bind(productId),
                        env.DB.prepare(
                            "DELETE FROM product_files WHERE product_id = ?"
                        ).bind(productId)
                    ]);

                    return json({ success: true }, 200, origin);
                }

                let form;
                try {
                    form = await request.formData();
                } catch {
                    return json({ success: false, error: "INVALID_MULTIPART" }, 400, origin);
                }

                const file = form.get("file");
                if (!file || typeof file.arrayBuffer !== "function" || file.size < 1) {
                    return json({ success: false, error: "FILE_REQUIRED" }, 400, origin);
                }

                if (file.size > 100 * 1024 * 1024) {
                    return json({ success: false, error: "FILE_TOO_LARGE" }, 413, origin);
                }

                const fileName = String(file.name || "download.bin")
                    .replace(/[\\\/\r\n"]/g, "_").slice(0, 180);

                const contentType = String(file.type || "application/octet-stream")
                    .split(";")[0].slice(0, 120);

                const objectKey = `products/${productId}/${crypto.randomUUID()}`;
                const bytes = new Uint8Array(await file.arrayBuffer());

                await putObject(env, objectKey, bytes, contentType);

                try {
                    await env.DB.batch([
                        env.DB.prepare(
                            "UPDATE products SET file_key = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
                        ).bind(objectKey, productId),
                        env.DB.prepare(
                            "INSERT INTO product_files (product_id, file_name, content_type, file_size) " +
                            "VALUES (?, ?, ?, ?) ON CONFLICT(product_id) DO UPDATE SET " +
                            "file_name = excluded.file_name, content_type = excluded.content_type, " +
                            "file_size = excluded.file_size, updated_at = CURRENT_TIMESTAMP"
                        ).bind(productId, fileName, contentType, file.size)
                    ]);
                } catch (error) {
                    await deleteObject(env, objectKey).catch(() => {});
                    throw error;
                }

                if (product.file_key && product.file_key !== objectKey) {
                    await deleteObject(env, product.file_key).catch(() => {});
                }

                return json({
                    success: true,
                    file: {
                        name: fileName,
                        content_type: contentType,
                        size: file.size
                    }
                }, 200, origin);
            }

            if (
                request.method === "GET" &&
                url.pathname === "/api/admin/downloads"
            ) {
                const auth = await requireAdmin(request, env, origin);
                if (auth.response) return auth.response;

                const report = await env.DB.prepare(
                    "SELECT d.order_id, d.user_id, d.product_id, p.title AS product_title, " +
                    "d.download_count, d.last_download_at, d.created_at " +
                    "FROM downloads d JOIN products p ON p.id = d.product_id " +
                    "ORDER BY d.last_download_at DESC LIMIT 200"
                ).all();

                return json({
                    success: true,
                    downloads: report.results || []
                }, 200, origin);
            }

            const adminReceiptMatch = url.pathname.match(
                /^\/api\/admin\/orders\/([a-f0-9-]{36})\/receipt$/
            );

            if (
                request.method === "GET" &&
                adminReceiptMatch
            ) {
                return await getOrderReceipt(
                    request, env, origin, adminReceiptMatch[1], true
                );
            }

            const userReceiptMatch = url.pathname.match(
                /^\/api\/orders\/([a-f0-9-]{36})\/receipt$/
            );

            if (
                request.method === "GET" &&
                userReceiptMatch
            ) {
                return await getOrderReceipt(
                    request, env, origin, userReceiptMatch[1], false
                );
            }

            const downloadMatch = url.pathname.match(
                /^\/api\/downloads\/([^/]+)$/
            );

            if (request.method === "GET" && downloadMatch) {
                const session = await getSession(request, env);

                if (!session) {
                    return json({ success: false, error: "UNAUTHENTICATED" }, 401, origin);
                }

                const orderId = decodeURIComponent(downloadMatch[1]);

                const entitlement = await env.DB.prepare(
                    "SELECT o.id, o.user_id, o.product_id, p.file_key, " +
                    "f.file_name, f.content_type " +
                    "FROM orders o " +
                    "JOIN downloads d ON d.order_id = o.id " +
                    "JOIN products p ON p.id = o.product_id " +
                    "LEFT JOIN product_files f ON f.product_id = p.id " +
                    "WHERE o.id = ? AND o.user_id = ? AND d.user_id = o.user_id " +
                    "AND d.product_id = o.product_id AND o.status = 'paid'"
                ).bind(orderId, session.user_id).first();

                if (!entitlement) {
                    return json({ success: false, error: "DOWNLOAD_NOT_AUTHORIZED" }, 403, origin);
                }

                if (!entitlement.file_key) {
                    return json({ success: false, error: "FILE_NOT_AVAILABLE" }, 404, origin);
                }

                const stored = await getObject(env, entitlement.file_key);

                if (!stored || !stored.body) {
                    return json({ success: false, error: "FILE_NOT_FOUND" }, 404, origin);
                }

                await env.DB.prepare(
                    "UPDATE downloads SET download_count = download_count + 1, " +
                    "last_download_at = CURRENT_TIMESTAMP " +
                    "WHERE order_id = ? AND user_id = ?"
                ).bind(orderId, session.user_id).run();

                const safeName = String(entitlement.file_name || "download.bin")
                    .replace(/[\\\/\r\n"]/g, "_").slice(0, 180);

                const headers = new Headers({
                    "Content-Type": entitlement.content_type || "application/octet-stream",
                    "Content-Disposition": `attachment; filename="${safeName}"`,
                    "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff"
                });

                if (origin === APP_ORIGIN) {
                    headers.set("Access-Control-Allow-Origin", APP_ORIGIN);
                    headers.set("Access-Control-Allow-Credentials", "true");
                    headers.set("Vary", "Origin");
                }

                return new Response(stored.body, { status: 200, headers });
            }

            // END PHASE4_STORAGE_ROUTES


            return json({
                success: false,
                error: "NOT_FOUND"
            }, 404, origin);
        } catch {
            return json({
                success: false,
                error: "INTERNAL_ERROR"
            }, 500, origin);
        }
    }
};
