// ============================================
// backend/src/test-worker.js - SourceMarket Auth Tests
// ============================================

import app, { hashOtp } from "./index.js";
import { deleteObject } from "./storage.js";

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

    let requestBody = body;

    const isPaymentRequest =
        method === "POST" &&
        /^\/api\/orders\/[^/]+\/payment$/.test(path);

    if (
        isPaymentRequest &&
        body !== null &&
        !(body instanceof FormData)
    ) {
        const form = new FormData();

        form.append("tracking_code", String(body.tracking_code || ""));
        form.append("card_last_four", String(body.card_last_four || ""));

        if (body.paid_at) {
            form.append("paid_at", String(body.paid_at));
        }

        const pngSignature = new Uint8Array([
            0x89, 0x50, 0x4E, 0x47,
            0x0D, 0x0A, 0x1A, 0x0A
        ]);

        form.append(
            "receipt",
            new Blob([pngSignature], { type: "image/png" }),
            "test-receipt.png"
        );

        requestBody = form;
    }

    const isFormData =
        typeof FormData !== "undefined" &&
        requestBody instanceof FormData;

    if (requestBody !== null && !isFormData) {
        headers.set("Content-Type", "application/json");
    }

    if (cookie) {
        headers.set("Cookie", cookie);
    }

    return app.fetch(
        new Request(`https://sourcemarket.pages.dev${path}`, {
            method,
            headers,
            body: requestBody === null
                ? undefined
                : isFormData
                    ? requestBody
                    : JSON.stringify(requestBody)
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

async function cleanup(env, emails) {
    const db = env.DB;

    for (const email of emails) {
        const user = await db.prepare(
            "SELECT id FROM users WHERE email = ? LIMIT 1"
        ).bind(email).first();

        if (user?.id) {
            const receipts = await db.prepare(`
                SELECT p.receipt_key
                FROM payments p
                INNER JOIN orders o ON o.id = p.order_id
                WHERE o.user_id = ?
                  AND p.receipt_key IS NOT NULL
            `).bind(user.id).all();

            for (const receipt of receipts.results || []) {
                await deleteObject(env, receipt.receipt_key);
            }

            await db.prepare(`
                DELETE FROM downloads WHERE user_id = ?
            `).bind(user.id).run();

            await db.prepare(`
                DELETE FROM payments
                WHERE order_id IN (
                    SELECT id FROM orders WHERE user_id = ?
                )
            `).bind(user.id).run();

            await db.prepare(
                "DELETE FROM orders WHERE user_id = ?"
            ).bind(user.id).run();
        }
        const keyInput = new TextEncoder().encode(`${email}:unknown`);
        const digest = await crypto.subtle.digest("SHA-256", keyInput);
        const keyHash = Array.from(new Uint8Array(digest))
            .map(byte => byte.toString(16).padStart(2, "0"))
            .join("");

        await db.prepare(
            "DELETE FROM admin_login_limits WHERE key_hash = ?"
        ).bind(keyHash).run();
        await db.prepare(`
            DELETE FROM user_sessions
            WHERE user_id IN (
                SELECT id FROM users WHERE email = ?
            )
        `).bind(email).run();

        await db.prepare(`
            DELETE FROM admin_sessions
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


async function createAdminPasswordHash(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));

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

    const encode = bytes => {
        let binary = "";
        for (const byte of bytes) {
            binary += String.fromCharCode(byte);
        }

        return btoa(binary)
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/g, "");
    };

    return `pbkdf2_sha256$100000$${encode(salt)}$${encode(derived)}`;
}

async function testAdminAuth(env, db, email, otherEmail) {
    const password = "Test-Admin-Password-2026";

    await seedOtp(
        db,
        email,
        "654321",
        "2099-01-01T00:00:00.000Z"
    );

    const userLogin = await verify(env, email, "654321");
    const userLoginData = await responseJson(userLogin);

    assert(userLogin.status === 200, "ADMIN_TEST_USER_LOGIN_FAILED");
    assert(userLoginData.success, "ADMIN_TEST_USER_SESSION_FAILED");

    const userCookieHeader = userLogin.headers.get("Set-Cookie") || "";
    const userMatch = userCookieHeader.match(/sm_session=([a-f0-9]{64})/);

    assert(userMatch, "ADMIN_TEST_USER_COOKIE_MISSING");

    const userCookie = `sm_session=${userMatch[1]}`;

    await seedOtp(db, otherEmail, "112233", "2099-01-01T00:00:00.000Z");

    const otherLogin = await verify(env, otherEmail, "112233");
    const otherLoginData = await responseJson(otherLogin);
    assert(otherLogin.status === 200 && otherLoginData.success, "PHASE5_OTHER_USER_LOGIN_FAILED");

    const otherCookieHeader = otherLogin.headers.get("Set-Cookie") || "";
    const otherMatch = otherCookieHeader.match(/sm_session=([a-f0-9]{64})/);
    assert(otherMatch, "PHASE5_OTHER_USER_COOKIE_MISSING");
    const otherCookie = `sm_session=${otherMatch[1]}`;

    const passwordHash = await createAdminPasswordHash(password);

    const adminEnv = {
        ...apiEnv(env),
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD_HASH: passwordHash
    };

    const wrongConfigEnv = {
        ...adminEnv,
        ADMIN_PASSWORD_HASH: "invalid-hash"
    };

    const malformed = await apiRequest(
        wrongConfigEnv,
        "/api/admin/login",
        "POST",
        { password },
        userCookie
    );

    assert(
        malformed.status === 503,
        "ADMIN_MALFORMED_HASH_NOT_REJECTED"
    );

    const wrongUser = await apiRequest(
        adminEnv,
        "/api/admin/me",
        "GET",
        null,
        userCookie
    );

    assert(
        wrongUser.status === 401,
        "USER_COOKIE_ACCEPTED_AS_ADMIN"
    );

    const dashboardUnauthorized = await apiRequest(
        adminEnv,
        "/api/admin/dashboard",
        "GET",
        null,
        null
    );

    assert(
        dashboardUnauthorized.status === 401,
        "DASHBOARD_ACCEPTED_UNAUTHENTICATED_REQUEST"
    );

    const login = await apiRequest(
        adminEnv,
        "/api/admin/login",
        "POST",
        { password },
        userCookie
    );

    const loginData = await responseJson(login);

    assert(login.status === 200, "ADMIN_LOGIN_FAILED");
    assert(loginData.success, "ADMIN_LOGIN_RESPONSE_FAILED");

    const adminCookieHeader = login.headers.get("Set-Cookie") || "";
    const adminMatch = adminCookieHeader.match(
        /sm_admin_session=([a-f0-9]{64})/
    );

    assert(adminMatch, "ADMIN_COOKIE_MISSING");
    assert(adminCookieHeader.includes("HttpOnly"), "ADMIN_COOKIE_HTTP_ONLY_MISSING");
    assert(adminCookieHeader.includes("Secure"), "ADMIN_COOKIE_SECURE_MISSING");
    assert(adminCookieHeader.includes("SameSite=Lax"), "ADMIN_COOKIE_SAMESITE_MISSING");

    const adminCookie = `sm_admin_session=${adminMatch[1]}`;

    const paymentSettingsResponse = await apiRequest(
        adminEnv,
        "/api/admin/payment-settings",
        "PUT",
        {
            card_number: "6037991234567890",
            card_holder: "SourceMarket Test",
            instructions: "Test payment instructions",
            enabled: true
        },
        adminCookie
    );

    assert(
        paymentSettingsResponse.status === 200,
        "PHASE5_TEST_PAYMENT_SETTINGS_SETUP_FAILED"
    );

    const me = await apiRequest(
        adminEnv,
        "/api/admin/me",
        "GET",
        null,
        adminCookie
    );

    const meData = await responseJson(me);

    assert(me.status === 200, "ADMIN_ME_FAILED");
    assert(meData.admin?.email === email, "ADMIN_EMAIL_MISMATCH");

    const dashboard = await apiRequest(
        adminEnv,
        "/api/admin/dashboard",
        "GET",
        null,
        adminCookie
    );

    const dashboardData = await responseJson(dashboard);

    assert(
        dashboard.status === 200,
        "ADMIN_DASHBOARD_REQUEST_FAILED"
    );

    assert(
        dashboardData.success === true,
        "ADMIN_DASHBOARD_RESPONSE_FAILED"
    );

    assert(
        dashboardData.admin?.email === email,
        "ADMIN_DASHBOARD_ADMIN_MISMATCH"
    );

    assert(
        dashboardData.timezone === "UTC",
        "ADMIN_DASHBOARD_TIMEZONE_MISMATCH"
    );

    assert(
        dashboardData.stats &&
        typeof dashboardData.stats.active_users === "number" &&
        typeof dashboardData.stats.published_products === "number" &&
        typeof dashboardData.stats.orders_today === "number" &&
        Array.isArray(dashboardData.stats.revenue_today),
        "ADMIN_DASHBOARD_STATS_INVALID"
    );

    for (const key of [
        "sales_by_day",
        "pending_orders",
        "recent_products",
        "recent_users"
    ]) {
        assert(
            Array.isArray(dashboardData[key]),
            `ADMIN_DASHBOARD_${key.toUpperCase()}_INVALID`
        );
    }


    // Product management API tests
    const productsUnauthorized = await apiRequest(
        adminEnv,
        "/api/admin/products",
        "GET",
        null,
        null
    );
    assert(productsUnauthorized.status === 401, "PRODUCTS_UNAUTHENTICATED_ACCESS");

    const productsAsUser = await apiRequest(
        adminEnv,
        "/api/admin/products",
        "GET",
        null,
        userCookie
    );
    assert(productsAsUser.status !== 200, "PRODUCTS_NORMAL_USER_ACCESS");

    const productPayload = {
        title: "Phase 2 Test Product",
        description: "Product management integration test",
        category: "Testing",
        price_amount: 1200,
        currency: "IRR",
        is_free: false,
        version: "1.0.0"
    };

    const createProduct = await apiRequest(
        adminEnv,
        "/api/admin/products",
        "POST",
        productPayload,
        adminCookie
    );
    const createProductData = await responseJson(createProduct);

    assert(createProduct.status === 201, "PRODUCT_CREATE_FAILED");
    assert(createProductData.success === true, "PRODUCT_CREATE_RESPONSE_INVALID");
    assert(typeof createProductData.product_id === "string", "PRODUCT_ID_MISSING");

    const productId = createProductData.product_id;
    const productPath = `/api/admin/products/${productId}`;

    const productList = await apiRequest(
        adminEnv,
        "/api/admin/products",
        "GET",
        null,
        adminCookie
    );
    const productListData = await responseJson(productList);

    assert(productList.status === 200, "PRODUCT_LIST_FAILED");
    assert(productListData.success === true, "PRODUCT_LIST_RESPONSE_INVALID");
    assert(Array.isArray(productListData.products), "PRODUCT_LIST_ARRAY_MISSING");
    assert(
        productListData.products.some(item => item.id === productId),
        "CREATED_PRODUCT_NOT_IN_LIST"
    );

    const updateProduct = await apiRequest(
        adminEnv,
        productPath,
        "PATCH",
        { title: "Updated Phase 2 Product" },
        adminCookie
    );
    assert(updateProduct.status === 200, "PRODUCT_UPDATE_FAILED");

    const invalidProduct = await apiRequest(
        adminEnv,
        productPath,
        "PATCH",
        { price_amount: -1 },
        adminCookie
    );
    assert(invalidProduct.status === 400, "PRODUCT_NEGATIVE_PRICE_ACCEPTED");

    const unknownField = await apiRequest(
        adminEnv,
        productPath,
        "PATCH",
        { unexpected_field: "invalid" },
        adminCookie
    );
    assert(unknownField.status === 400, "PRODUCT_UNKNOWN_FIELD_ACCEPTED");

    const publishProduct = await apiRequest(
        adminEnv,
        `${productPath}/publish`,
        "POST",
        {},
        adminCookie
    );
    assert(publishProduct.status === 200, "PRODUCT_PUBLISH_FAILED");

    const disableProduct = await apiRequest(
        adminEnv,
        `${productPath}/disable`,
        "POST",
        {},
        adminCookie
    );
    assert(disableProduct.status === 200, "PRODUCT_DISABLE_FAILED");

    const disposableProduct = await apiRequest(
        adminEnv,
        "/api/admin/products",
        "POST",
        {
            ...productPayload,
            title: "Disposable Phase 2 Product"
        },
        adminCookie
    );
    const disposableData = await responseJson(disposableProduct);

    assert(disposableProduct.status === 201, "DISPOSABLE_PRODUCT_CREATE_FAILED");

    const unpublishedProductResponse = await apiRequest(
        adminEnv,
        `/api/products/${disposableData.product_id}`,
        "GET"
    );

    assert(
        unpublishedProductResponse.status === 404,
        "UNPUBLISHED_PRODUCT_DETAILS_EXPOSED"
    );

    const unpublishedListResponse = await apiRequest(
        adminEnv,
        "/api/products",
        "GET"
    );
    const unpublishedListData = await responseJson(unpublishedListResponse);

    assert(
        !unpublishedListData.products.some(
            item => item.id === disposableData.product_id
        ),
        "UNPUBLISHED_PRODUCT_IN_PUBLIC_LIST"
    );


    const disposableDelete = await apiRequest(
        adminEnv,
        `/api/admin/products/${disposableData.product_id}`,
        "DELETE",
        null,
        adminCookie
    );
    assert(disposableDelete.status === 200, "PRODUCT_DELETE_FAILED");

    const userRecord = await db.prepare(
        "SELECT id FROM users WHERE email = ? LIMIT 1"
    ).bind(email).first();

    assert(userRecord?.id, "PRODUCT_TEST_USER_NOT_FOUND");

    const historyOrderId = crypto.randomUUID();

    await db.prepare(`
        INSERT INTO orders (
            id, user_id, product_id, product_title,
            amount, currency, status
        )
        VALUES (?, ?, ?, ?, ?, ?, 'pending_review')
    `).bind(
        historyOrderId,
        userRecord.id,
        productId,
        "Updated Phase 2 Product",
        1200,
        "IRR"
    ).run();

    const protectedDelete = await apiRequest(
        adminEnv,
        productPath,
        "DELETE",
        null,
        adminCookie
    );
    const protectedDeleteData = await responseJson(protectedDelete);

    assert(protectedDelete.status === 409, "PRODUCT_WITH_HISTORY_DELETED");
    assert(
        protectedDeleteData.error === "PRODUCT_HAS_HISTORY",
        "PRODUCT_HISTORY_ERROR_INVALID"
    );

    await db.prepare(
        "DELETE FROM orders WHERE id = ?"
    ).bind(historyOrderId).run();

    const finalDelete = await apiRequest(
        adminEnv,
        productPath,
        "DELETE",
        null,
        adminCookie
    );
    assert(finalDelete.status === 200, "PRODUCT_DELETE_AFTER_CLEANUP_FAILED");


    // Phase 3: Orders and Payments integration tests
    const orderProductResponse = await apiRequest(
        adminEnv,
        "/api/admin/products",
        "POST",
        {
            title: "Phase 3 Order Test Product",
            description: "Orders and payments integration test",
            category: "Testing",
            price_amount: 2500,
            currency: "IRR",
            is_free: false,
            version: "1.0.0"
        },
        adminCookie
    );

    const orderProductData = await responseJson(orderProductResponse);
    assert(orderProductResponse.status === 201, "ORDER_TEST_PRODUCT_CREATE_FAILED");

    const orderProductId = orderProductData.product_id;
    assert(typeof orderProductId === "string", "ORDER_TEST_PRODUCT_ID_MISSING");

    const orderProductPublish = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}/publish`,
        "POST",
        {},
        adminCookie
    );
    assert(orderProductPublish.status === 200, "ORDER_TEST_PRODUCT_PUBLISH_FAILED");

    // PUBLIC_PRODUCT_API_TESTS
    const publicProductsResponse = await apiRequest(
        adminEnv,
        "/api/products",
        "GET"
    );
    const publicProductsData = await responseJson(publicProductsResponse);

    assert(publicProductsResponse.status === 200, "PUBLIC_PRODUCT_LIST_FAILED");
    assert(publicProductsData.success === true, "PUBLIC_PRODUCT_LIST_INVALID");
    assert(Array.isArray(publicProductsData.products), "PUBLIC_PRODUCT_LIST_MISSING");
    assert(
        publicProductsData.products.some(item => item.id === orderProductId),
        "PUBLISHED_PRODUCT_MISSING_FROM_PUBLIC_LIST"
    );
    assert(
        !JSON.stringify(publicProductsData).includes("file_key") &&
        !JSON.stringify(publicProductsData).includes("image_key"),
        "PUBLIC_PRODUCT_LIST_EXPOSED_PRIVATE_KEYS"
    );

    const publicProductResponse = await apiRequest(
        adminEnv,
        `/api/products/${orderProductId}`,
        "GET"
    );
    const publicProductData = await responseJson(publicProductResponse);

    assert(publicProductResponse.status === 200, "PUBLIC_PRODUCT_DETAILS_FAILED");
    assert(
        publicProductData.success === true &&
        publicProductData.product?.id === orderProductId,
        "PUBLIC_PRODUCT_DETAILS_INVALID"
    );
    assert(
        !JSON.stringify(publicProductData).includes("file_key") &&
        !JSON.stringify(publicProductData).includes("image_key"),
        "PUBLIC_PRODUCT_DETAILS_EXPOSED_PRIVATE_KEYS"
    );

    const filteredProductsResponse = await apiRequest(
        adminEnv,
        "/api/products?category=Testing",
        "GET"
    );
    const filteredProductsData = await responseJson(filteredProductsResponse);

    assert(filteredProductsResponse.status === 200, "PUBLIC_PRODUCT_FILTER_FAILED");
    assert(
        filteredProductsData.products.every(item => item.category === "Testing"),
        "PUBLIC_PRODUCT_CATEGORY_FILTER_INVALID"
    );

    const searchProductsResponse = await apiRequest(
        adminEnv,
        "/api/products?search=Phase%203%20Order",
        "GET"
    );
    const searchProductsData = await responseJson(searchProductsResponse);

    assert(searchProductsResponse.status === 200, "PUBLIC_PRODUCT_SEARCH_FAILED");
    assert(
        searchProductsData.products.some(item => item.id === orderProductId),
        "PUBLIC_PRODUCT_SEARCH_RESULT_MISSING"
    );

    const missingPublicProductResponse = await apiRequest(
        adminEnv,
        `/api/products/${crypto.randomUUID()}`,
        "GET"
    );

    assert(
        missingPublicProductResponse.status === 404,
        "UNKNOWN_PUBLIC_PRODUCT_WAS_EXPOSED"
    );
    // END PUBLIC_PRODUCT_API_TESTS


    const ordersUnauthorized = await apiRequest(
        adminEnv,
        "/api/orders",
        "GET",
        null,
        null
    );
    assert(ordersUnauthorized.status === 401, "USER_ORDERS_UNAUTHENTICATED_ACCESS");

    const createOrderResponse = await apiRequest(
        adminEnv,
        "/api/orders",
        "POST",
        { product_id: orderProductId },
        userCookie
    );

    const createOrderData = await responseJson(createOrderResponse);
    assert(
        [200, 201].includes(createOrderResponse.status),
        "ORDER_CREATE_FAILED"
    );
    assert(createOrderData.success === true, "ORDER_CREATE_RESPONSE_INVALID");

    const orderRecord = await db.prepare(`
        SELECT id, amount, currency, status
        FROM orders
        WHERE user_id = ? AND product_id = ?
        ORDER BY created_at DESC
        LIMIT 1
    `).bind(userRecord.id, orderProductId).first();

    assert(orderRecord?.id, "ORDER_DATABASE_RECORD_MISSING");
    assert(orderRecord.amount === 2500, "ORDER_AMOUNT_NOT_FROM_DATABASE");
    assert(orderRecord.currency === "IRR", "ORDER_CURRENCY_INVALID");
    assert(orderRecord.status === "pending_payment", "ORDER_INITIAL_STATUS_INVALID");

    const userOrdersResponse = await apiRequest(
        adminEnv,
        "/api/orders",
        "GET",
        null,
        userCookie
    );
    const userOrdersData = await responseJson(userOrdersResponse);

    assert(userOrdersResponse.status === 200, "USER_ORDERS_REQUEST_FAILED");
    assert(
        Array.isArray(userOrdersData.orders) &&
        userOrdersData.orders.some(item => item.id === orderRecord.id),
        "USER_ORDER_NOT_IN_OWN_LIST"
    );

    const paymentPayload = {
        tracking_code: "PHASE3-TRACK-001",
        card_last_four: "1234",
        paid_at: "2026-12-14T00:00:00.000Z"
    };

    const paymentResponse = await apiRequest(
        adminEnv,
        `/api/orders/${orderRecord.id}/payment`,
        "POST",
        paymentPayload,
        userCookie
    );

    assert(
        [200, 201].includes(paymentResponse.status),
        "ORDER_PAYMENT_SUBMISSION_FAILED"
    );

    const paymentRecord = await db.prepare(`
        SELECT id, tracking_code, card_last_four, status
        FROM payments
        WHERE order_id = ?
        LIMIT 1
    `).bind(orderRecord.id).first();

    assert(paymentRecord?.id, "ORDER_PAYMENT_RECORD_MISSING");
    assert(paymentRecord.tracking_code === paymentPayload.tracking_code, "PAYMENT_TRACKING_CODE_INVALID");
    assert(paymentRecord.card_last_four === "1234", "PAYMENT_CARD_LAST_FOUR_INVALID");
    assert(paymentRecord.status === "pending", "PAYMENT_INITIAL_STATUS_INVALID");

    const duplicatePayment = await apiRequest(
        adminEnv,
        `/api/orders/${orderRecord.id}/payment`,
        "POST",
        {
            tracking_code: "PHASE3-TRACK-DUPLICATE",
            card_last_four: "5678"
        },
        userCookie
    );
    assert(duplicatePayment.status === 409, "DUPLICATE_PAYMENT_ACCEPTED");

    const adminOrdersUnauthorized = await apiRequest(
        adminEnv,
        "/api/admin/orders",
        "GET",
        null,
        null
    );
    assert(adminOrdersUnauthorized.status === 401, "ADMIN_ORDERS_UNAUTHENTICATED_ACCESS");

    const adminOrdersAsUser = await apiRequest(
        adminEnv,
        "/api/admin/orders",
        "GET",
        null,
        userCookie
    );
    assert(adminOrdersAsUser.status !== 200, "NORMAL_USER_ADMIN_ORDERS_ACCESS");

    const adminOrdersResponse = await apiRequest(
        adminEnv,
        "/api/admin/orders?status=pending_review",
        "GET",
        null,
        adminCookie
    );
    const adminOrdersData = await responseJson(adminOrdersResponse);

    assert(adminOrdersResponse.status === 200, "ADMIN_ORDERS_LIST_FAILED");
    assert(
        Array.isArray(adminOrdersData.orders) &&
        adminOrdersData.orders.some(item => item.id === orderRecord.id),
        "ORDER_MISSING_FROM_ADMIN_LIST"
    );

    const orderDetailsResponse = await apiRequest(
        adminEnv,
        `/api/admin/orders/${orderRecord.id}`,
        "GET",
        null,
        adminCookie
    );
    const orderDetailsData = await responseJson(orderDetailsResponse);

    assert(orderDetailsResponse.status === 200, "ADMIN_ORDER_DETAILS_FAILED");
    assert(orderDetailsData.order?.id === orderRecord.id, "ADMIN_ORDER_DETAILS_INVALID");

    const approveResponse = await apiRequest(
        adminEnv,
        `/api/admin/orders/${orderRecord.id}/approve`,
        "POST",
        { admin_note: "Phase 3 approval test" },
        adminCookie
    );
    assert(approveResponse.status === 200, "ORDER_APPROVAL_FAILED");

    const approvedOrder = await db.prepare(`
        SELECT status FROM orders WHERE id = ?
    `).bind(orderRecord.id).first();

    const approvedPayment = await db.prepare(`
        SELECT status, admin_note FROM payments WHERE order_id = ?
    `).bind(orderRecord.id).first();

    const downloadRecord = await db.prepare(`
        SELECT order_id, user_id, product_id
        FROM downloads
        WHERE order_id = ?
    `).bind(orderRecord.id).first();

    assert(approvedOrder?.status === "paid", "ORDER_NOT_MARKED_PAID");
    assert(approvedPayment?.status === "approved", "PAYMENT_NOT_APPROVED");
    assert(approvedPayment?.admin_note === "Phase 3 approval test", "APPROVAL_NOTE_NOT_SAVED");
    assert(downloadRecord?.order_id === orderRecord.id, "APPROVAL_DOWNLOAD_RECORD_MISSING");

    const duplicateApproval = await apiRequest(
        adminEnv,
        `/api/admin/orders/${orderRecord.id}/approve`,
        "POST",
        {},
        adminCookie
    );
    assert(duplicateApproval.status === 409, "DUPLICATE_APPROVAL_ACCEPTED");

    const rejectPaidOrder = await apiRequest(
        adminEnv,
        `/api/admin/orders/${orderRecord.id}/reject`,
        "POST",
        {},
        adminCookie
    );
    assert(rejectPaidOrder.status === 409, "PAID_ORDER_REJECTED");

    // Create a second order to verify the rejection path.
    const secondOrderResponse = await apiRequest(
        adminEnv,
        "/api/orders",
        "POST",
        { product_id: orderProductId },
        userCookie
    );
    assert(
        [200, 201].includes(secondOrderResponse.status),
        "SECOND_ORDER_CREATE_FAILED"
    );

    const secondOrder = await db.prepare(`
        SELECT id FROM orders
        WHERE user_id = ? AND product_id = ? AND status = 'pending_payment'
        ORDER BY created_at DESC
        LIMIT 1
    `).bind(userRecord.id, orderProductId).first();

    assert(secondOrder?.id, "SECOND_ORDER_DATABASE_RECORD_MISSING");

    const secondPaymentResponse = await apiRequest(
        adminEnv,
        `/api/orders/${secondOrder.id}/payment`,
        "POST",
        {
            tracking_code: "PHASE3-TRACK-002",
            card_last_four: "9876"
        },
        userCookie
    );
    assert(
        [200, 201].includes(secondPaymentResponse.status),
        "SECOND_PAYMENT_SUBMISSION_FAILED"
    );

    const rejectResponse = await apiRequest(
        adminEnv,
        `/api/admin/orders/${secondOrder.id}/reject`,
        "POST",
        { admin_note: "Phase 3 rejection test" },
        adminCookie
    );
    assert(rejectResponse.status === 200, "ORDER_REJECTION_FAILED");

    const rejectedOrder = await db.prepare(`
        SELECT status FROM orders WHERE id = ?
    `).bind(secondOrder.id).first();

    const rejectedPayment = await db.prepare(`
        SELECT status, admin_note FROM payments WHERE order_id = ?
    `).bind(secondOrder.id).first();

    assert(rejectedOrder?.status === "rejected", "ORDER_NOT_MARKED_REJECTED");
    assert(rejectedPayment?.status === "rejected", "PAYMENT_NOT_REJECTED");
    assert(rejectedPayment?.admin_note === "Phase 3 rejection test", "REJECTION_NOTE_NOT_SAVED");

    const duplicateRejection = await apiRequest(
        adminEnv,
        `/api/admin/orders/${secondOrder.id}/reject`,
        "POST",
        {},
        adminCookie
    );
    assert(duplicateRejection.status === 409, "DUPLICATE_REJECTION_ACCEPTED");

    const secondPaymentAgain = await apiRequest(
        adminEnv,
        `/api/orders/${secondOrder.id}/payment`,
        "POST",
        paymentPayload,
        userCookie
    );
    assert(secondPaymentAgain.status === 409, "REJECTED_ORDER_PAYMENT_RESUBMITTED");

    // PHASE5_PAYMENT_TESTS

    const makeReceiptForm = (tracking, lastFour, bytes, type, filename) => {
        const form = new FormData();
        form.append("tracking_code", tracking);
        form.append("card_last_four", lastFour);
        form.append("receipt", new Blob([bytes], { type }), filename);
        return form;
    };

    const createPhase5Order = async () => {
        const response = await apiRequest(
            adminEnv, "/api/orders", "POST",
            { product_id: orderProductId }, userCookie
        );
        const data = await responseJson(response);
        assert([200, 201].includes(response.status), "PHASE5_ORDER_CREATE_FAILED");
        assert(data.order_id, "PHASE5_ORDER_ID_MISSING");
        return data.order_id;
    };

    const publicSettingsResponse = await apiRequest(
        adminEnv, "/api/payment-settings", "GET"
    );
    const publicSettings = await responseJson(publicSettingsResponse);

    assert(publicSettingsResponse.status === 200, "PHASE5_PUBLIC_SETTINGS_FAILED");
    assert(publicSettings.settings?.enabled === true, "PHASE5_SETTINGS_NOT_ENABLED");
    assert(
        publicSettings.settings?.card_number === "6037991234567890",
        "PHASE5_PUBLIC_CARD_MISSING"
    );

    const unauthorizedSettings = await apiRequest(
        adminEnv,
        "/api/admin/payment-settings",
        "PUT",
        {
            card_number: "6037991234567890",
            card_holder: "Unauthorized",
            instructions: "",
            enabled: true
        },
        userCookie
    );
    assert(unauthorizedSettings.status === 401, "PHASE5_USER_SETTINGS_UPDATE_ALLOWED");

    const disabledOrderId = await createPhase5Order();

    const disableSettings = await apiRequest(
        adminEnv,
        "/api/admin/payment-settings",
        "PUT",
        {
            card_number: "6037991234567890",
            card_holder: "SourceMarket Test",
            instructions: "Test payment instructions",
            enabled: false
        },
        adminCookie
    );
    assert(disableSettings.status === 200, "PHASE5_DISABLE_SETTINGS_FAILED");

    const disabledPublicResponse = await apiRequest(
        adminEnv, "/api/payment-settings", "GET"
    );
    const disabledPublic = await responseJson(disabledPublicResponse);

    assert(
        disabledPublicResponse.status === 200 &&
        disabledPublic.settings?.enabled === false &&
        !disabledPublic.settings?.card_number,
        "PHASE5_DISABLED_CARD_EXPOSED"
    );

    const png = new Uint8Array([
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x00
    ]);

    const disabledPayment = await apiRequest(
        adminEnv,
        `/api/orders/${disabledOrderId}/payment`,
        "POST",
        makeReceiptForm("PHASE5-DISABLED-001", "1234", png, "image/png", "disabled.png"),
        userCookie
    );
    assert(disabledPayment.status === 503, "PHASE5_DISABLED_PAYMENT_ACCEPTED");

    const enableSettings = await apiRequest(
        adminEnv,
        "/api/admin/payment-settings",
        "PUT",
        {
            card_number: "6037991234567890",
            card_holder: "SourceMarket Test",
            instructions: "Test payment instructions",
            enabled: true
        },
        adminCookie
    );
    assert(enableSettings.status === 200, "PHASE5_ENABLE_SETTINGS_FAILED");

    const expiredOrderId = await createPhase5Order();

    await db.prepare(`
        UPDATE orders
        SET expires_at = datetime('now', '-1 minute')
        WHERE id = ? AND status = 'pending_payment'
    `).bind(expiredOrderId).run();

    const expiredPayment = await apiRequest(
        adminEnv,
        `/api/orders/${expiredOrderId}/payment`,
        "POST",
        makeReceiptForm("PHASE5-EXPIRED-001", "1234", png, "image/png", "expired.png"),
        userCookie
    );
    assert(expiredPayment.status === 409, "PHASE5_EXPIRED_PAYMENT_ACCEPTED");

    const expiredRecord = await db.prepare(
        "SELECT status, cancelled_at FROM orders WHERE id = ?"
    ).bind(expiredOrderId).first();

    assert(
        expiredRecord?.status === "cancelled" && expiredRecord.cancelled_at,
        "PHASE5_EXPIRATION_FAILED"
    );

    const invalidOrderId = await createPhase5Order();

    const invalidReceipt = await apiRequest(
        adminEnv,
        `/api/orders/${invalidOrderId}/payment`,
        "POST",
        makeReceiptForm(
            "PHASE5-INVALID-001",
            "1234",
            new Uint8Array([0, 1, 2, 3]),
            "image/png",
            "invalid.png"
        ),
        userCookie
    );
    assert(invalidReceipt.status === 415, "PHASE5_INVALID_RECEIPT_ACCEPTED");

    const oversizedOrderId = await createPhase5Order();
    const oversizedBytes = new Uint8Array(5 * 1024 * 1024 + 1);
    oversizedBytes.set(png);

    const oversizedReceipt = await apiRequest(
        adminEnv,
        `/api/orders/${oversizedOrderId}/payment`,
        "POST",
        makeReceiptForm(
            "PHASE5-OVERSIZE-001",
            "1234",
            oversizedBytes,
            "image/png",
            "oversized.png"
        ),
        userCookie
    );
    assert(oversizedReceipt.status === 413, "PHASE5_OVERSIZED_RECEIPT_ACCEPTED");

    const receiptOrderId = await createPhase5Order();

    const receiptSubmission = await apiRequest(
        adminEnv,
        `/api/orders/${receiptOrderId}/payment`,
        "POST",
        makeReceiptForm(
            "PHASE5-RECEIPT-001",
            "4321",
            png,
            "image/png",
            "phase5-receipt.png"
        ),
        userCookie
    );

    const receiptSubmissionData = await responseJson(receiptSubmission);
    assert(receiptSubmission.status === 201, "PHASE5_RECEIPT_SUBMISSION_FAILED");
    assert(
        receiptSubmissionData.status === "pending_review",
        "PHASE5_RECEIPT_STATUS_INVALID"
    );

    const receiptRecord = await db.prepare(`
        SELECT p.amount, p.receipt_key, p.receipt_file_name,
               p.receipt_content_type, p.receipt_file_size,
               o.amount AS order_amount
        FROM payments p
        INNER JOIN orders o ON o.id = p.order_id
        WHERE p.order_id = ?
        LIMIT 1
    `).bind(receiptOrderId).first();

    assert(receiptRecord?.receipt_key, "PHASE5_RECEIPT_KEY_MISSING");
    assert(
        receiptRecord.amount === receiptRecord.order_amount,
        "PHASE5_AMOUNT_NOT_FROM_DATABASE"
    );
    assert(
        receiptRecord.receipt_file_name === "phase5-receipt.png",
        "PHASE5_RECEIPT_FILENAME_INVALID"
    );
    assert(
        receiptRecord.receipt_content_type === "image/png",
        "PHASE5_RECEIPT_TYPE_INVALID"
    );
    assert(
        receiptRecord.receipt_file_size === png.byteLength,
        "PHASE5_RECEIPT_SIZE_INVALID"
    );

    const ownerReceipt = await apiRequest(
        adminEnv,
        `/api/orders/${receiptOrderId}/receipt`,
        "GET",
        null,
        userCookie
    );
    assert(ownerReceipt.status === 200, "PHASE5_OWNER_RECEIPT_ACCESS_FAILED");

    const ownerBytes = new Uint8Array(await ownerReceipt.arrayBuffer());
    assert(
        ownerBytes.length === png.length &&
        ownerBytes.every((value, index) => value === png[index]),
        "PHASE5_OWNER_RECEIPT_CONTENT_INVALID"
    );

    const adminReceipt = await apiRequest(
        adminEnv,
        `/api/admin/orders/${receiptOrderId}/receipt`,
        "GET",
        null,
        adminCookie
    );
    assert(adminReceipt.status === 200, "PHASE5_ADMIN_RECEIPT_ACCESS_FAILED");

    const otherReceipt = await apiRequest(
        adminEnv,
        `/api/orders/${receiptOrderId}/receipt`,
        "GET",
        null,
        otherCookie
    );
    assert(otherReceipt.status === 404, "PHASE5_OTHER_USER_RECEIPT_ACCESS_ALLOWED");

    const anonymousReceipt = await apiRequest(
        adminEnv,
        `/api/orders/${receiptOrderId}/receipt`,
        "GET"
    );
    assert(
        anonymousReceipt.status === 401,
        "PHASE5_ANONYMOUS_RECEIPT_ACCESS_ALLOWED"
    );

    const adminDetails = await apiRequest(
        adminEnv,
        `/api/admin/orders/${receiptOrderId}`,
        "GET",
        null,
        adminCookie
    );
    const adminDetailsText = await adminDetails.text();

    assert(adminDetails.status === 200, "PHASE5_ADMIN_DETAILS_FAILED");
    assert(
        !adminDetailsText.includes(receiptRecord.receipt_key),
        "PHASE5_ADMIN_RECEIPT_KEY_LEAKED"
    );

    const userOrders = await apiRequest(
        adminEnv, "/api/orders", "GET", null, userCookie
    );
    const userOrdersText = await userOrders.text();

    assert(userOrders.status === 200, "PHASE5_USER_ORDERS_FAILED");
    assert(
        !userOrdersText.includes(receiptRecord.receipt_key),
        "PHASE5_USER_RECEIPT_KEY_LEAKED"
    );

    // END PHASE5_PAYMENT_TESTS



    // PHASE4_STORAGE_TESTS

    assert(
        env.TIGRIS_ACCESS_KEY_ID &&
        env.TIGRIS_SECRET_ACCESS_KEY &&
        env.TIGRIS_BUCKET,
        "TIGRIS_TEST_CONFIGURATION_MISSING"
    );

    const uploadForm = new FormData();
    uploadForm.append(
        "file",
        new Blob(["SourceMarket Phase 4 storage test"], {
            type: "text/plain"
        }),
        "phase4-test.txt"
    );

    const uploadResponse = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}/file`,
        "POST",
        uploadForm,
        adminCookie
    );

    if (uploadResponse.status !== 200) {
        const uploadErrorBody = await uploadResponse.clone()
            .text()
            .catch(() => "");

        throw new Error(
            `PHASE4_ADMIN_UPLOAD_FAILED_STATUS_${uploadResponse.status}: ` +
            uploadErrorBody.slice(0, 1200)
        );
    }

    const uploadData = await responseJson(uploadResponse);
    assert(uploadData.success === true, "PHASE4_UPLOAD_RESPONSE_INVALID");

    const metadataResponse = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}/file`,
        "GET",
        null,
        adminCookie
    );

    assert(metadataResponse.status === 200, "PHASE4_METADATA_FAILED");

    const metadata = await responseJson(metadataResponse);

    assert(
        metadata.file?.file_name === "phase4-test.txt",
        "PHASE4_METADATA_INVALID"
    );

    const unauthorizedForm = new FormData();
    unauthorizedForm.append(
        "file",
        new Blob(["unauthorized"], { type: "text/plain" }),
        "unauthorized.txt"
    );

    const unauthorizedUpload = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}/file`,
        "POST",
        unauthorizedForm,
        userCookie
    );

    assert(
        unauthorizedUpload.status === 401,
        "PHASE4_USER_UPLOAD_ALLOWED"
    );

    const noSessionDownload = await apiRequest(
        adminEnv,
        `/api/downloads/${orderRecord.id}`,
        "GET"
    );

    assert(
        noSessionDownload.status === 401,
        "PHASE4_DOWNLOAD_WITHOUT_SESSION_ALLOWED"
    );

    const rejectedDownload = await apiRequest(
        adminEnv,
        `/api/downloads/${secondOrder.id}`,
        "GET",
        null,
        userCookie
    );

    assert(
        rejectedDownload.status === 403,
        "PHASE4_REJECTED_ORDER_DOWNLOAD_ALLOWED"
    );

    const paidDownload = await apiRequest(
        adminEnv,
        `/api/downloads/${orderRecord.id}`,
        "GET",
        null,
        userCookie
    );

    assert(paidDownload.status === 200, "PHASE4_PAID_DOWNLOAD_FAILED");

    const downloadedContent = await paidDownload.text();

    assert(
        downloadedContent === "SourceMarket Phase 4 storage test",
        "PHASE4_DOWNLOAD_CONTENT_MISMATCH"
    );

    const owner = await db.prepare(
        "SELECT user_id FROM orders WHERE id = ?"
    ).bind(orderRecord.id).first();

    const phase4DownloadRecord = await db.prepare(
        "SELECT download_count FROM downloads WHERE order_id = ? AND user_id = ?"
    ).bind(orderRecord.id, owner.user_id).first();

    assert(
        Number(phase4DownloadRecord?.download_count) >= 1,
        "PHASE4_DOWNLOAD_COUNT_NOT_UPDATED"
    );

    const reportResponse = await apiRequest(
        adminEnv,
        "/api/admin/downloads",
        "GET",
        null,
        adminCookie
    );

    assert(reportResponse.status === 200, "PHASE4_REPORT_FAILED");

    const report = await responseJson(reportResponse);

    assert(
        Array.isArray(report.downloads),
        "PHASE4_REPORT_INVALID"
    );

    const deleteResponse = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}/file`,
        "DELETE",
        null,
        adminCookie
    );

    assert(deleteResponse.status === 200, "PHASE4_DELETE_FAILED");

    const afterDelete = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}/file`,
        "GET",
        null,
        adminCookie
    );

    const deletedData = await responseJson(afterDelete);

    assert(
        afterDelete.status === 200 && deletedData.file === null,
        "PHASE4_METADATA_DELETE_FAILED"
    );

    // END PHASE4_STORAGE_TESTS


    // Cleanup all Phase 3, Phase 4 and Phase 5 test orders.
    const testReceipts = await db.prepare(`
        SELECT p.receipt_key
        FROM payments p
        INNER JOIN orders o ON o.id = p.order_id
        WHERE o.product_id = ?
          AND p.receipt_key IS NOT NULL
    `).bind(orderProductId).all();

    for (const receipt of testReceipts.results || []) {
        await deleteObject(env, receipt.receipt_key);
    }

    await db.prepare(`
        DELETE FROM downloads
        WHERE product_id = ?
    `).bind(orderProductId).run();

    await db.prepare(`
        DELETE FROM payments
        WHERE order_id IN (
            SELECT id FROM orders WHERE product_id = ?
        )
    `).bind(orderProductId).run();

    await db.prepare(`
        DELETE FROM orders WHERE product_id = ?
    `).bind(orderProductId).run();

    const deleteOrderProduct = await apiRequest(
        adminEnv,
        `/api/admin/products/${orderProductId}`,
        "DELETE",
        null,
        adminCookie
    );
    assert(deleteOrderProduct.status === 200, "ORDER_TEST_PRODUCT_CLEANUP_FAILED");

    const normalMe = await apiRequest(
        adminEnv,
        "/api/auth/me",
        "GET",
        null,
        adminCookie
    );

    assert(
        normalMe.status === 401,
        "ADMIN_COOKIE_ACCEPTED_AS_USER"
    );

    const logout = await apiRequest(
        adminEnv,
        "/api/admin/logout",
        "POST",
        {},
        adminCookie
    );

    assert(logout.status === 200, "ADMIN_LOGOUT_FAILED");

    const afterLogout = await apiRequest(
        adminEnv,
        "/api/admin/me",
        "GET",
        null,
        adminCookie
    );

    assert(
        afterLogout.status === 401,
        "ADMIN_SESSION_NOT_REVOKED"
    );

    const wrongStatuses = [];

    for (let i = 0; i < 5; i++) {
        const response = await apiRequest(
            adminEnv,
            "/api/admin/login",
            "POST",
            { password: "Wrong-Password-For-Test" },
            userCookie
        );

        wrongStatuses.push(response.status);
    }

    assert(
        wrongStatuses.every(status => status === 401),
        "ADMIN_WRONG_PASSWORD_HANDLING_FAILED"
    );

    const blocked = await apiRequest(
        adminEnv,
        "/api/admin/login",
        "POST",
        { password },
        userCookie
    );

    assert(
        blocked.status === 429,
        "ADMIN_LOGIN_RATE_LIMIT_FAILED"
    );

    return {
        passed: true,
        checks: [
            "malformed_hash_rejected",
            "user_admin_cookie_separation",
            "admin_login",
            "admin_session_cookie",
            "admin_me",
            "dashboard_unauthorized_rejected",
            "dashboard_authenticated_access",
            "dashboard_response_structure",
            "admin_logout",
            "admin_session_revocation",
            "five_failed_attempts",
            "rate_limit",
            "phase4_admin_upload",
            "phase4_file_metadata",
            "phase4_user_upload_denied",
            "phase4_unauthenticated_download_denied",
            "phase4_rejected_order_download_denied",
            "phase4_paid_download",
            "phase4_download_count",
            "phase4_admin_download_report",
            "phase4_file_delete",
            "phase5_payment_settings",
            "phase5_payment_disabled",
            "phase5_order_expiration",
            "phase5_receipt_validation",
            "phase5_receipt_upload",
            "phase5_owner_admin_receipt_access",
            "phase5_other_user_receipt_denied",
            "phase5_receipt_key_not_exposed"
        ]
    };
}


export default {
    async scheduled(controller, env, ctx) {
        if (!env.DB) {
            throw new Error("TEST_DATABASE_NOT_CONFIGURED");
        }

        await env.DB.prepare(`
            UPDATE orders
            SET status = 'cancelled',
                cancelled_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE status = 'pending_payment'
              AND expires_at IS NOT NULL
              AND datetime(expires_at) <= CURRENT_TIMESTAMP
        `).run();
    },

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
            concurrent: `concurrent-${suffix}@test.invalid`,
            admin: `admin-${suffix}@test.invalid`,
            other: `other-${suffix}@test.invalid`
        };

        const testEmails = Object.values(emails);

        let result;
        let status = 200;
        let cleanupPassed = false;
        let paymentSettingsSnapshot = null;
        let paymentSettingsSnapshotTaken = false;

        try {
            const schema = await env.DB.prepare(`
                SELECT name
                FROM sqlite_master
                WHERE type = 'table'
                AND name IN ('email_otps', 'user_sessions', 'users', 'admin_sessions', 'admin_login_limits', 'payment_settings')
            `).all();

            const tables = (schema.results || []).map(row => row.name);
            const required = [
                "email_otps",
                "user_sessions",
                "users",
                "admin_sessions",
                "admin_login_limits",
                "payment_settings"
            ];
            const missing = required.filter(name => !tables.includes(name));

            assert(missing.length === 0, "MIGRATIONS_INCOMPLETE");

            paymentSettingsSnapshot = await env.DB.prepare(`
                SELECT card_number, card_holder, instructions, enabled, updated_at
                FROM payment_settings
                WHERE id = 1
            `).first();

            paymentSettingsSnapshotTaken = true;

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

            const admin = await testAdminAuth(
                authEnv,
                env.DB,
                emails.admin,
                emails.other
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
                    concurrent_otp_verification: concurrent,
                    admin_authentication: admin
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
                if (paymentSettingsSnapshotTaken) {
                    if (paymentSettingsSnapshot) {
                        await env.DB.prepare(`
                            INSERT INTO payment_settings (
                                id, card_number, card_holder,
                                instructions, enabled, updated_at
                            )
                            VALUES (1, ?, ?, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET
                                card_number = excluded.card_number,
                                card_holder = excluded.card_holder,
                                instructions = excluded.instructions,
                                enabled = excluded.enabled,
                                updated_at = excluded.updated_at
                        `).bind(
                            paymentSettingsSnapshot.card_number,
                            paymentSettingsSnapshot.card_holder,
                            paymentSettingsSnapshot.instructions,
                            paymentSettingsSnapshot.enabled,
                            paymentSettingsSnapshot.updated_at
                        ).run();
                    } else {
                        await env.DB.prepare(
                            "DELETE FROM payment_settings WHERE id = 1"
                        ).run();
                    }
                }
            } catch (error) {
                cleanupPassed = false;
                var settingsRestoreError = String(error?.message || error);
            }

            try {
                const dataCleanupPassed = await cleanup(env, testEmails);
                cleanupPassed = !settingsRestoreError && dataCleanupPassed;
            } catch (error) {
                cleanupPassed = false;
                var cleanupError = String(error?.message || error);
            }
        }

        if (!cleanupPassed) {
            return json({
                success: false,
                error: "TEST_DATA_CLEANUP_FAILED",
                test_error: result?.error || null,
                cleanup_error: cleanupError || settingsRestoreError || "CLEANUP_ASSERTION_FAILED",
                tests: result?.tests || null
            }, 500);
        }

        return json({
            ...result,
            cleanup: { success: true }
        }, status);
    }
};
