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
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        }
    });
}

async function runConcurrentTest(db, email, count) {
    const requests = Array.from({ length: count }, async () => {
        const result = await db.prepare(TEST_LIMIT_SQL).bind(
            crypto.randomUUID(),
            email,
            "test-only-hash",
            "2099-01-01T00:00:00.000Z",
            email,
            email
        ).run();

        return Number(result.meta?.changes || 0);
    });

    const results = await Promise.all(requests);

    return {
        total: count,
        accepted: results.reduce((sum, value) => sum + value, 0)
    };
}

async function cleanup(db, emails) {
    for (const email of emails) {
        await db.prepare(
            "DELETE FROM email_otps WHERE email = ?"
        ).bind(email).run();

        const remaining = await db.prepare(
            "SELECT COUNT(*) AS total FROM email_otps WHERE email = ?"
        ).bind(email).first();

        if (Number(remaining?.total || 0) !== 0) {
            throw new Error("TEST_DATA_CLEANUP_FAILED");
        }
    }

    return true;
}

export default {
    async fetch(request, env) {
        if (request.method !== "POST") {
            return json({ error: "METHOD_NOT_ALLOWED" }, 405);
        }

        if (!env.DB || !env.TEST_RUN_SECRET) {
            return json({ error: "TEST_CONFIGURATION_MISSING" }, 503);
        }

        const supplied = request.headers.get("Authorization") || "";

        if (supplied !== `Bearer ${env.TEST_RUN_SECRET}`) {
            return json({ error: "UNAUTHORIZED" }, 401);
        }

        const url = new URL(request.url);

        if (url.pathname !== "/run-tests") {
            return json({ error: "NOT_FOUND" }, 404);
        }

        const suffix = crypto.randomUUID().replaceAll("-", "");
        const cooldownEmail = `cooldown-${suffix}@test.invalid`;
        const hourlyEmail = `hourly-${suffix}@test.invalid`;
        const testEmails = [cooldownEmail, hourlyEmail];

        let result;
        let status = 200;
        let cleanupPassed = false;

        try {
            const schema = await env.DB.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('email_otps', 'user_sessions', 'users')"
            ).all();

            const tables = (schema.results || []).map(row => row.name);
            const required = ["email_otps", "user_sessions", "users"];
            const missing = required.filter(name => !tables.includes(name));

            if (missing.length) {
                status = 500;
                result = {
                    success: false,
                    error: "MIGRATIONS_INCOMPLETE",
                    missing_tables: missing
                };
            } else {
                const cooldown = await runConcurrentTest(
                    env.DB,
                    cooldownEmail,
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
                    hourlyEmail,
                    "seed-hash",
                    "2099-01-01T00:00:00.000Z",
                    crypto.randomUUID(),
                    hourlyEmail,
                    "seed-hash",
                    "2099-01-01T00:00:00.000Z"
                ).run();

                const hourly = await runConcurrentTest(
                    env.DB,
                    hourlyEmail,
                    20
                );

                const cooldownPassed = cooldown.accepted === 1;
                const hourlyPassed = hourly.accepted === 1;

                result = {
                    success: cooldownPassed && hourlyPassed,
                    tests: {
                        concurrent_cooldown: {
                            ...cooldown,
                            expected_accepted: 1,
                            passed: cooldownPassed
                        },
                        concurrent_hourly_limit: {
                            ...hourly,
                            expected_accepted: 1,
                            passed: hourlyPassed
                        }
                    }
                };

                if (!result.success) {
                    status = 500;
                }
            }
        } catch {
            status = 500;
            result = {
                success: false,
                error: "TEST_EXECUTION_FAILED"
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
            cleanup: {
                success: true
            }
        }, status);
    }
};
