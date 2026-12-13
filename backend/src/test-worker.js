// ============================================
// backend/src/test-worker.js - SourceMarket Auth Tests
// ============================================

import app, { hashOtp } from "./index.js";

const TEST_OTP_SECRET = "SourceMarket-Isolated-Test-Secret-2026";

const TEST_LIMIT_SQL = `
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
`;

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
        }
    });
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

async function runConcurrentTest(db, email, count) {
    const results = await Promise.all(
        Array.from({ length: count }, async () => {
            const result = await db.prepare(TEST_LIMIT_SQL).bind(
                crypto.randomUUID(),
                email,
                "test-only-hash",
                "2099-01-01T00:00:00.000Z",
                email,
                email
            ).run();

            return Number(result.meta?.changes || 0);
        })
    );

    return {
        total: count,
        accepted: results.reduce((sum, value) => sum + value, 0)
    };
}

async function seedOtp(db, email, code, expiresAt) {
    const hash = await hashOtp(email, code, TEST_OTP_SECRET);

    await db.prepare(`
        INSERT INTO email_otps (
            id, email, code_hash, expires_at
        ) VALUES (?, ?, ?, ?)
    `).bind(
        crypto.randomUUID(),
        email,
        hash,
        expiresAt
    ).run();
}

function apiEnv(env) {
    return {
        ...env,
        OTP_HASH_SECRET: TEST_OTP_SECRET
    };
}

async function apiRequest(
    env,
    path,
    method = "POST",
    body = null,
    cookie = null,
    origin = "https://sourcemarket.pages.dev"
) {
    const headers = new Headers();

    if (origin !== null) {
        headers.set("Origin", origin);
    }

    if (body !== null) {
        headers.set("Content-Type", "application/json");
    }

    if (cookie) {
        headers.set("Cookie", cookie);
    }

    return app.fetch(
        new Request(`https://sourcemarket.pages.dev${path}`, {
            method,
            headers,
            body: body === null ? undefined : JSON.stringify(body)
        }),
        apiEnv(env)
    );
}

async function responseJson(response) {
    return response.json();
}

async function verify(env, email, code) {
    return apiRequest(
        env,
        "/api/auth/verify-code",
        "POST",
        { email, code }
    );
}

async function testOriginProtection(env) {
    const missingOrigin = await apiRequest(
        env,
        "/api/auth/logout",
        "POST",
        null,
        null,
        null
    );

    const missingBody = await responseJson(missingOrigin);

    assert(
        missingOrigin.status === 403 &&
        missingBody.error === "ORIGIN_REQUIRED",
        "MISSING_ORIGIN_NOT_BLOCKED"
    );

    const invalidOrigin = await apiRequest(
        env,
        "/api/auth/logout",
        "POST",
        null,
        null,
        "https://attacker.invalid"
    );

    const invalidBody = await responseJson(invalidOrigin);

    assert(
        invalidOrigin.status === 403 &&
        invalidBody.error === "ORIGIN_NOT_ALLOWED",
        "INVALID_ORIGIN_NOT_BLOCKED"
    );

    return {
        missing_origin: true,
        invalid_origin: true
    };
}

async function cleanup(db, emails) {
    for (const email of emails) {
        await db.prepare(`
            DELETE FROM user_sessions
            WHERE user_id IN (
                SELECT id FROM users WHERE email = ?
            )
        `).bind(email).run();

        await db.prepare(
            "DELETE FROM email_otps WHERE email = ?"
        ).bind(email).run();

        await db.prepare(
            "DELETE FROM users WHERE email = ?"
        ).bind(email).run();

        const remaining = await db.prepare(`
            SELECT
                (SELECT COUNT(*) FROM email_otps WHERE email = ?) +
                (SELECT COUNT(*) FROM users WHERE email = ?) AS total
        `).bind(email, email).first();

        assert(
            Number(remaining?.total || 0) === 0,
            "TEST_DATA_CLEANUP_FAILED"
        );
    }

    return true;
}

async function testSuccessfulAuth(env, db, email) {
    await seedOtp(
        db,
        email,
        "123456",
        "2099-01-01T00:00:00.000Z"
    );

    const response = await verify(env, email, "123456");
    const data = await responseJson(response);

    assert(response.status === 200, "AUTH_STATUS_FAILED");
    assert(data.success === true, "AUTH_RESPONSE_FAILED");

    const cookieHeader = response.headers.get("Set-Cookie") || "";
    const match = cookieHeader.match(/sm_session=([a-f0-9]{64})/);

    assert(match, "SESSION_COOKIE_MISSING");
    assert(cookieHeader.includes("HttpOnly"), "COOKIE_HTTP_ONLY_MISSING");
    assert(cookieHeader.includes("Secure"), "COOKIE_SECURE_MISSING");

    const cookie = `sm_session=${match[1]}`;

    const me = await apiRequest(
        env,
        "/api/auth/me",
        "GET",
        null,
        cookie
    );

    const meData = await responseJson(me);

    assert(me.status === 200, "SESSION_ME_FAILED");
    assert(meData.user?.email === email, "SESSION_USER_MISMATCH");

    const reused = await verify(env, email, "123456");

    assert(reused.status === 400, "OTP_REUSE_ACCEPTED");

    const logout = await apiRequest(
        env,
        "/api/auth/logout",
        "POST",
        {},
        cookie
    );

    const logoutData = await responseJson(logout);

    assert(logout.status === 200, "LOGOUT_FAILED");
    assert(logoutData.success === true, "LOGOUT_RESPONSE_FAILED");

    const afterLogout = await apiRequest(
        env,
        "/api/auth/me",
        "GET",
        null,
        cookie
    );

    assert(afterLogout.status === 401, "SESSION_STILL_ACTIVE");

    return {
        passed: true,
        checks: [
            "otp_verification",
            "session_creation",
            "session_me",
            "otp_reuse_rejected",
            "logout",
            "session_revocation"
        ]
    };
}

async function testWrongOtp(env, db, email) {
    await seedOtp(
        db,
        email,
        "123456",
        "2099-01-01T00:00:00.000Z"
    );

    for (let i = 0; i < 5; i++) {
        const response = await verify(env, email, "999999");
        const data = await responseJson(response);

        assert(response.status === 400, "WRONG_OTP_STATUS_FAILED");
        assert(data.error === "INVALID_OTP", "WRONG_OTP_ACCEPTED");
    }

    const sixth = await verify(env, email, "999999");
    const sixthData = await responseJson(sixth);

    assert(
        sixthData.error === "OTP_INVALID_OR_EXPIRED",
        "OTP_ATTEMPT_LIMIT_FAILED"
    );

    return {
        passed: true,
        checks: ["wrong_code_rejected", "five_attempt_limit"]
    };
}

async function testExpiredOtp(env, db, email) {
    await seedOtp(
        db,
        email,
        "123456",
        "2000-01-01T00:00:00.000Z"
    );

    const response = await verify(env, email, "123456");
    const data = await responseJson(response);

    assert(response.status === 400, "EXPIRED_OTP_ACCEPTED");
    assert(
        data.error === "OTP_INVALID_OR_EXPIRED",
        "EXPIRED_OTP_ERROR_MISMATCH"
    );

    return { passed: true };
}

async function testSuspendedUser(env, db, email) {
    await db.prepare(`
        INSERT INTO users (id, email, status)
        VALUES (?, ?, 'suspended')
    `).bind(
        crypto.randomUUID(),
        email
    ).run();

    await seedOtp(
        db,
        email,
        "123456",
        "2099-01-01T00:00:00.000Z"
    );

    const response = await verify(env, email, "123456");
    const data = await responseJson(response);

    assert(response.status === 403, "SUSPENDED_USER_ACCEPTED");
    assert(
        data.error === "ACCOUNT_UNAVAILABLE",
        "SUSPENDED_USER_ERROR_MISMATCH"
    );

    return { passed: true };
}

async function testConcurrentVerification(env, db, email) {
    await seedOtp(
        db,
        email,
        "123456",
        "2099-01-01T00:00:00.000Z"
    );

    const responses = await Promise.all(
        Array.from(
            { length: 10 },
            () => verify(env, email, "123456")
        )
    );

    const accepted = responses.filter(
        response => response.status === 200
    ).length;

    assert(accepted === 1, "CONCURRENT_OTP_REUSE");

    return {
        passed: true,
        total: 10,
        accepted,
        expected_accepted: 1
    };
}

export default {
    async fetch(request, env) {
        if (request.method !== "POST") {
            return json({ error: "METHOD_NOT_ALLOWED" }, 405);
        }

        if (!env.DB || !env.TEST_RUN_SECRET) {
            return json({ error: "TEST_CONFIGURATION_MISSING" }, 503);
        }

        const authorization = request.headers.get("Authorization") || "";

        if (authorization !== `Bearer ${env.TEST_RUN_SECRET}`) {
            return json({ error: "UNAUTHORIZED" }, 401);
        }

        if (new URL(request.url).pathname !== "/run-tests") {
            return json({ error: "NOT_FOUND" }, 404);
        }

        const suffix = crypto.randomUUID().replaceAll("-", "");

        const emails = {
            cooldown: `cooldown-${suffix}@test.invalid`,
            hourly: `hourly-${suffix}@test.invalid`,
            success: `success-${suffix}@test.invalid`,
            wrong: `wrong-${suffix}@test.invalid`,
            expired: `expired-${suffix}@test.invalid`,
            suspended: `suspended-${suffix}@test.invalid`,
            concurrent: `concurrent-${suffix}@test.invalid`
        };

        const testEmails = Object.values(emails);

        let result;
        let status = 200;
        let cleanupPassed = false;

        try {
            const schema = await env.DB.prepare(`
                SELECT name
                FROM sqlite_master
                WHERE type = 'table'
                AND name IN ('email_otps', 'user_sessions', 'users')
            `).all();

            const tables = (schema.results || []).map(row => row.name);
            const required = ["email_otps", "user_sessions", "users"];
            const missing = required.filter(name => !tables.includes(name));

            assert(missing.length === 0, "MIGRATIONS_INCOMPLETE");

            const cooldown = await runConcurrentTest(
                env.DB,
                emails.cooldown,
                20
            );

            await env.DB.prepare(`
                INSERT INTO email_otps (
                    id, email, code_hash, expires_at, created_at
                ) VALUES
                    (?, ?, ?, ?, datetime('now', '-10 minutes')),
                    (?, ?, ?, ?, datetime('now', '-20 minutes'))
            `).bind(
                crypto.randomUUID(),
                emails.hourly,
                "seed-hash",
                "2099-01-01T00:00:00.000Z",
                crypto.randomUUID(),
                emails.hourly,
                "seed-hash",
                "2099-01-01T00:00:00.000Z"
            ).run();

            const hourly = await runConcurrentTest(
                env.DB,
                emails.hourly,
                20
            );

            assert(cooldown.accepted === 1, "COOLDOWN_CONCURRENCY_FAILED");
            assert(hourly.accepted === 1, "HOURLY_LIMIT_CONCURRENCY_FAILED");

            const authEnv = apiEnv(env);

            const originProtection = await testOriginProtection(authEnv);

            const auth = await testSuccessfulAuth(
                authEnv,
                env.DB,
                emails.success
            );

            const wrong = await testWrongOtp(
                authEnv,
                env.DB,
                emails.wrong
            );

            const expired = await testExpiredOtp(
                authEnv,
                env.DB,
                emails.expired
            );

            const suspended = await testSuspendedUser(
                authEnv,
                env.DB,
                emails.suspended
            );

            const concurrent = await testConcurrentVerification(
                authEnv,
                env.DB,
                emails.concurrent
            );

            result = {
                success: true,
                tests: {
                    concurrent_cooldown: {
                        ...cooldown,
                        expected_accepted: 1,
                        passed: true
                    },
                    concurrent_hourly_limit: {
                        ...hourly,
                        expected_accepted: 1,
                        passed: true
                    },
                    origin_protection: originProtection,
                    authentication: auth,
                    wrong_otp: wrong,
                    expired_otp: expired,
                    suspended_user: suspended,
                    concurrent_otp_verification: concurrent
                }
            };
        } catch (error) {
            status = 500;
            result = {
                success: false,
                error: String(error?.message || "TEST_EXECUTION_FAILED")
            };
        } finally {
            try {
                cleanupPassed = await cleanup(env.DB, testEmails);
            } catch {
                cleanupPassed = false;
            }
        }

        if (!cleanupPassed) {
            return json({
                success: false,
                error: "TEST_DATA_CLEANUP_FAILED",
                tests: result?.tests || null
            }, 500);
        }

        return json({
            ...result,
            cleanup: { success: true }
        }, status);
    }
};
