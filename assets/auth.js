"use strict";

// ============================================
// assets/auth.js - public OTP login + header auth state
// ============================================

(() => {
    const API = "/api";

    function getEl(selector, root = document) {
        return root.querySelector(selector);
    }

    function getEls(selector, root = document) {
        return Array.from(root.querySelectorAll(selector));
    }

    function persianDigits(value) {
        const map = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
        return String(value).replace(/\d/g, d => map[Number(d)]);
    }

    function getErrorMessage(code) {
        const messages = {
            UNAUTHENTICATED: "برای ادامه باید وارد حساب کاربری شوید.",
            INVALID_EMAIL: "ایمیل معتبر نیست.",
            INVALID_CODE_FORMAT: "کد باید ۶ رقم باشد.",
            OTP_INVALID_OR_EXPIRED: "کد اشتباه است یا منقضی شده است.",
            INVALID_OTP: "کد وارد شده اشتباه است.",
            OTP_TOO_MANY_ATTEMPTS: "تعداد تلاش‌ها بیش از حد مجاز بوده است. کمی بعد دوباره تلاش کنید.",
            ACCOUNT_UNAVAILABLE: "این حساب کاربری در دسترس نیست.",
            SERVICE_NOT_CONFIGURED: "سرویس احراز هویت موقتاً در دسترس نیست.",
            RATE_LIMITED: "درخواست‌ها بیش از حد مجاز بوده است. کمی بعد تلاش کنید.",
            REQUEST_TOO_LARGE: "حجم درخواست بیش از حد مجاز است.",
            UNSUPPORTED_CONTENT_TYPE: "نوع محتوای درخواست نامعتبر است.",
            INVALID_JSON: "اطلاعات ارسالی نامعتبر است.",
            INVALID_REQUEST_BODY: "اطلاعات ارسالی نامعتبر است.",
            LOGGED_OUT: "از حساب کاربری خارج شدید."
        };
        return messages[code] || "خطایی در انجام درخواست رخ داد. دوباره تلاش کنید.";
    }

    function safeEmail(value) {
        if (typeof value !== "string") return "";
        return value.trim().toLowerCase();
    }

    // ===== header auth state ============================================

    async function loadMe() {
        try {
            const response = await fetch(`${API}/auth/me`, {
                method: "GET",
                credentials: "include",
                cache: "no-store"
            });
            const data = await response.json();
            if (response.ok && data.success && data.user) {
                return data.user;
            }
            return null;
        } catch (error) {
            console.error("[auth] /auth/me failed:", error);
            return null;
        }
    }

    function applyHeaderState(user) {
        const loginLinks = getEls(".header-actions .login, header .login");
        if (!loginLinks.length) return;

        loginLinks.forEach(link => {
            link.innerHTML = "";
            const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
            use.setAttribute("href", "#i-user");
            icon.appendChild(use);
            link.appendChild(icon);

            if (user) {
                const text = document.createTextNode("حساب من");
                link.appendChild(text);
                link.setAttribute("href", "dashboard.html");
                link.dataset.authed = "1";
                link.title = user.email || "";
                link.removeAttribute("data-auth-trigger");
            } else {
                const text = document.createTextNode("ورود | ثبت‌نام");
                link.appendChild(text);
                link.setAttribute("href", "login.html");
                link.dataset.authTrigger = "1";
                link.removeAttribute("data-authed");
            }
        });
    }

    // ===== login page form ==============================================

    function initLoginPage() {
        const page = getEl("[data-auth-page='login']");
        if (!page) return;

        const stepEmail = getEl("#auth-step-email", page);
        const stepCode = getEl("#auth-step-code", page);
        const emailInput = getEl("#auth-email", page);
        const codeInput = getEl("#auth-code", page);
        const sendBtn = getEl("#auth-send", page);
        const verifyBtn = getEl("#auth-verify", page);
        const resendBtn = getEl("#auth-resend", page);
        const backBtn = getEl("#auth-back", page);
        const emailDisplay = getEl("#auth-email-display", page);
        const messageBox = getEl("#auth-message", page);
        const countdownEl = getEl("#auth-countdown", page);

        let pendingEmail = "";
        let countdownTimer = null;
        let countdownEndsAt = 0;
        let sending = false;
        let verifying = false;

        function showMessage(message, type = "info") {
            if (!messageBox) return;
            messageBox.textContent = message || "";
            messageBox.dataset.type = type;
            messageBox.hidden = !message;
        }

        function setButtonState(button, busy, busyText) {
            if (!button) return;
            if (busy) {
                button.setAttribute("aria-disabled", "true");
                button.dataset.originalText = button.textContent;
                button.textContent = busyText;
            } else {
                button.removeAttribute("aria-disabled");
                if (button.dataset.originalText !== undefined) {
                    button.textContent = button.dataset.originalText;
                }
            }
        }

        function startCountdown(seconds) {
            if (!countdownEl || !resendBtn) return;
            countdownEndsAt = Date.now() + seconds * 1000;
            resendBtn.hidden = true;
            countdownEl.hidden = false;

            const tick = () => {
                const remaining = Math.max(0, Math.ceil((countdownEndsAt - Date.now()) / 1000));
                if (remaining <= 0) {
                    clearInterval(countdownTimer);
                    countdownTimer = null;
                    countdownEl.hidden = true;
                    resendBtn.hidden = false;
                    countdownEl.textContent = "";
                    return;
                }
                countdownEl.textContent = `ارسال مجدد کد تا ${persianDigits(remaining)} ثانیه`;
            };

            if (countdownTimer) clearInterval(countdownTimer);
            tick();
            countdownTimer = setInterval(tick, 1000);
        }

        function showStep(which) {
            if (stepEmail) stepEmail.hidden = which !== "email";
            if (stepCode) stepCode.hidden = which !== "code";
        }

        async function requestCode(email) {
            const response = await fetch(`${API}/auth/request-code`, {
                method: "POST",
                credentials: "include",
                cache: "no-store",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success) {
                const err = new Error(data.error || "REQUEST_FAILED");
                err.code = data.error;
                err.attemptsRemaining = data.attempts_remaining;
                throw err;
            }
            return data;
        }

        async function verifyCode(email, code) {
            const response = await fetch(`${API}/auth/verify-code`, {
                method: "POST",
                credentials: "include",
                cache: "no-store",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, code })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success) {
                const err = new Error(data.error || "VERIFY_FAILED");
                err.code = data.error;
                err.attemptsRemaining = data.attempts_remaining;
                throw err;
            }
            return data;
        }

        async function handleSend() {
            if (sending) return;
            const email = safeEmail(emailInput?.value || "");
            if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                showMessage("لطفاً یک ایمیل معتبر وارد کنید.", "error");
                emailInput?.focus();
                return;
            }

            sending = true;
            setButtonState(sendBtn, true, "در حال ارسال کد...");
            showMessage("در حال ارسال کد...");

            try {
                await requestCode(email);
                pendingEmail = email;
                if (emailDisplay) emailDisplay.textContent = email;
                showStep("code");
                showMessage("کد تأیید به ایمیل شما ارسال شد. پوشه‌ی Spam را هم بررسی کنید.", "success");
                startCountdown(60);
                codeInput?.focus();
            } catch (error) {
                console.error("[auth] request-code failed:", error);
                showMessage(getErrorMessage(error.code), "error");
            } finally {
                sending = false;
                setButtonState(sendBtn, false);
            }
        }

        async function handleVerify() {
            if (verifying || !pendingEmail) return;
            const code = String(codeInput?.value || "").trim();
            if (!/^\d{6}$/.test(code)) {
                showMessage("کد باید دقیقاً ۶ رقم باشد.", "error");
                codeInput?.focus();
                return;
            }

            verifying = true;
            setButtonState(verifyBtn, true, "در حال تأیید...");
            showMessage("در حال تأیید کد...");

            try {
                await verifyCode(pendingEmail, code);
                showMessage("ورود موفق بود. در حال انتقال...", "success");
                const next = new URLSearchParams(window.location.search).get("next");
                const target = next || "dashboard.html";
                window.location.href = target;
            } catch (error) {
                console.error("[auth] verify-code failed:", error);
                let msg = getErrorMessage(error.code);
                if (error.attemptsRemaining !== undefined && error.attemptsRemaining > 0) {
                    msg += ` (تلاش‌های باقی‌مانده: ${persianDigits(error.attemptsRemaining)})`;
                }
                showMessage(msg, "error");
            } finally {
                verifying = false;
                setButtonState(verifyBtn, false);
            }
        }

        function handleResend() {
            if (!pendingEmail) return;
            if (countdownTimer) return;
            handleSend();
        }

        function handleBack() {
            pendingEmail = "";
            if (countdownTimer) {
                clearInterval(countdownTimer);
                countdownTimer = null;
            }
            if (countdownEl) {
                countdownEl.hidden = true;
                countdownEl.textContent = "";
            }
            if (resendBtn) resendBtn.hidden = true;
            if (codeInput) codeInput.value = "";
            showStep("email");
            showMessage("");
            emailInput?.focus();
        }

        sendBtn?.addEventListener("click", event => {
            event.preventDefault();
            handleSend();
        });
        verifyBtn?.addEventListener("click", event => {
            event.preventDefault();
            handleVerify();
        });
        resendBtn?.addEventListener("click", event => {
            event.preventDefault();
            handleResend();
        });
        backBtn?.addEventListener("click", event => {
            event.preventDefault();
            handleBack();
        });

        emailInput?.addEventListener("keydown", event => {
            if (event.key === "Enter") {
                event.preventDefault();
                handleSend();
            }
        });
        codeInput?.addEventListener("keydown", event => {
            if (event.key === "Enter") {
                event.preventDefault();
                handleVerify();
            }
        });
        codeInput?.addEventListener("input", event => {
            const cleaned = event.target.value.replace(/\D/g, "").slice(0, 6);
            event.target.value = cleaned;
        });

        showStep("email");
        showMessage("");
        emailInput?.focus();
    }

    // ===== global logout trigger ========================================

    function bindLogoutTriggers() {
        document.addEventListener("click", async event => {
            const trigger = event.target.closest("[data-logout]");
            if (!trigger) return;
            event.preventDefault();
            try {
                await fetch(`${API}/auth/logout`, {
                    method: "POST",
                    credentials: "include",
                    cache: "no-store",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({})
                });
            } catch (error) {
                console.error("[auth] logout failed:", error);
            }
            window.location.href = "index.html";
        });
    }

    // ===== boot ==========================================================

    async function boot() {
        bindLogoutTriggers();
        initLoginPage();
        if (document.querySelector("header")) {
            const user = await loadMe();
            applyHeaderState(user);
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", boot);
    } else {
        boot();
    }
})();
