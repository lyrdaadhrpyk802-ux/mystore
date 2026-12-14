"use strict";

// ============================================
// assets/payment.js - order details + manual payment submission
// ============================================

(() => {
    const API = "/api";
    const ALLOWED_RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("order_id");

    const root = document.querySelector("[data-payment-page]");
    if (!root) return;

    const els = {
        loading: root.querySelector("#pay-loading"),
        errorBox: root.querySelector("#pay-error"),
        content: root.querySelector("#pay-content"),
        orderTitle: root.querySelector("#pay-order-title"),
        orderAmount: root.querySelector("#pay-amount"),
        orderStatus: root.querySelector("#pay-status"),
        orderExpires: root.querySelector("#pay-expires"),
        countdown: root.querySelector("#pay-countdown"),
        settingsBox: root.querySelector("#pay-settings"),
        cardNumber: root.querySelector("#pay-card-number"),
        cardHolder: root.querySelector("#pay-card-holder"),
        instructions: root.querySelector("#pay-instructions"),
        form: root.querySelector("#pay-form"),
        trackingCode: root.querySelector("#pay-tracking-code"),
        cardLastFour: root.querySelector("#pay-card-last-four"),
        receipt: root.querySelector("#pay-receipt"),
        receiptHint: root.querySelector("#pay-receipt-hint"),
        submitBtn: root.querySelector("#pay-submit"),
        formMessage: root.querySelector("#pay-form-message"),
        backToDashboard: root.querySelector("#pay-back-dashboard")
    };

    let currentOrder = null;
    let countdownTimer = null;
    let submitting = false;

    function persianDigits(value) {
        const map = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
        return String(value).replace(/\d/g, d => map[Number(d)]);
    }

    function formatPrice(amount, currency) {
        const formatted = new Intl.NumberFormat("fa-IR").format(Number(amount));
        const currencyNames = { IRR: "ریال", IRT: "تومان", toman: "تومان", toman_ir: "تومان" };
        const unit = currencyNames[currency] || currency || "";
        return `${formatted} ${unit}`;
    }

    function show(view) {
        if (els.loading) els.loading.hidden = view !== "loading";
        if (els.errorBox) els.errorBox.hidden = view !== "error";
        if (els.content) els.content.hidden = view !== "content";
    }

    function showError(message) {
        if (els.errorBox) {
            els.errorBox.textContent = message || "خطایی رخ داد.";
            if (els.backToDashboard) els.backToDashboard.hidden = false;
        }
        show("error");
    }

    function getErrorMessage(code) {
        const messages = {
            UNAUTHENTICATED: "برای ادامه باید وارد حساب کاربری شوید.",
            ORDER_NOT_FOUND: "سفارش یافت نشد.",
            ORDER_NOT_PAYABLE: "این سفارش قابل پرداخت نیست یا منقضی شده است.",
            PAYMENT_METHOD_UNAVAILABLE: "پرداخت کارت‌به‌کارت موقتاً غیرفعال است.",
            RECEIPT_REQUIRED: "فایل رسید الزامی است.",
            RECEIPT_TOO_LARGE: "حجم فایل رسید نباید بیش از ۵ مگابایت باشد.",
            INVALID_RECEIPT_TYPE: "فرمت رسید باید JPEG، PNG، WebP یا PDF باشد.",
            INVALID_RECEIPT: "فایل رسید نامعتبر است.",
            INVALID_TRACKING_CODE: "کد پیگیری باید ۳ تا ۶۴ کاراکتر باشد.",
            INVALID_CARD_LAST_FOUR: "چهار رقم آخر کارت باید دقیقاً ۴ رقم باشد.",
            INVALID_PAYMENT_FIELDS: "اطلاعات ارسالی نامعتبر است.",
            SERVICE_NOT_CONFIGURED: "سرویس موقتاً در دسترس نیست.",
            RATE_LIMITED: "درخواست‌ها بیش از حد مجاز بوده است. کمی بعد تلاش کنید."
        };
        return messages[code] || "خطایی در انجام درخواست رخ داد. دوباره تلاش کنید.";
    }

    function statusLabel(status) {
        const map = {
            pending_payment: "در انتظار پرداخت",
            pending_review: "در انتظار بررسی ادمین",
            paid: "پرداخت‌شده",
            rejected: "رد شده",
            expired: "منقضی",
            cancelled: "لغو شده"
        };
        return map[status] || status || "";
    }

    async function requireAuth() {
        try {
            const response = await fetch(`${API}/auth/me`, {
                method: "GET",
                credentials: "include",
                cache: "no-store"
            });
            if (response.status === 401) {
                const next = encodeURIComponent(`payment.html?order_id=${encodeURIComponent(orderId)}`);
                window.location.href = `login.html?next=${next}`;
                return false;
            }
            return true;
        } catch (error) {
            console.error("[payment] auth check failed:", error);
            return true;
        }
    }

    async function loadOrder() {
        const response = await fetch(`${API}/orders`, {
            method: "GET",
            credentials: "include",
            cache: "no-store"
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            const err = new Error(data.error || "ORDERS_FAILED");
            err.code = data.error;
            throw err;
        }
        const list = Array.isArray(data.orders) ? data.orders : [];
        const found = list.find(o => o.id === orderId);
        if (!found) {
            const err = new Error("ORDER_NOT_FOUND");
            err.code = "ORDER_NOT_FOUND";
            throw err;
        }
        return found;
    }

    async function loadSettings() {
        const response = await fetch(`${API}/payment-settings`, {
            method: "GET",
            credentials: "include",
            cache: "no-store"
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            return { enabled: false, card_number: null, card_holder: null, instructions: "" };
        }
        return data.settings || {};
    }

    function startCountdown(expiresAtIso) {
        if (!els.countdown) return;
        const endsAt = Date.parse(expiresAtIso);
        if (!Number.isFinite(endsAt)) {
            els.countdown.hidden = true;
            return;
        }

        const tick = () => {
            const remaining = endsAt - Date.now();
            if (remaining <= 0) {
                clearInterval(countdownTimer);
                countdownTimer = null;
                els.countdown.textContent = "سفارش منقضی شده است.";
                els.countdown.dataset.type = "expired";
                if (els.submitBtn) els.submitBtn.disabled = true;
                return;
            }
            const totalSeconds = Math.floor(remaining / 1000);
            const hours = Math.floor(totalSeconds / 3600);
            const minutes = Math.floor((totalSeconds % 3600) / 60);
            const seconds = totalSeconds % 60;
            const parts = [];
            if (hours > 0) parts.push(`${persianDigits(hours)} ساعت`);
            parts.push(`${persianDigits(String(minutes).padStart(2, "0"))} دقیقه`);
            parts.push(`${persianDigits(String(seconds).padStart(2, "0"))} ثانیه`);
            els.countdown.textContent = `زمان باقی‌مانده: ${parts.join(" و ")}`;
        };

        if (countdownTimer) clearInterval(countdownTimer);
        tick();
        countdownTimer = setInterval(tick, 1000);
    }

    function renderSettings(settings) {
        if (!settings || !settings.enabled) {
            if (els.settingsBox) {
                els.settingsBox.hidden = false;
                els.settingsBox.dataset.state = "disabled";
                if (els.cardNumber) els.cardNumber.textContent = "—";
                if (els.cardHolder) els.cardHolder.textContent = "—";
                if (els.instructions) els.instructions.textContent = "پرداخت کارت‌به‌کارت موقتاً غیرفعال است.";
            }
            if (els.submitBtn) els.submitBtn.disabled = true;
            return;
        }

        if (els.settingsBox) {
            els.settingsBox.hidden = false;
            els.settingsBox.dataset.state = "enabled";
        }
        if (els.cardNumber) {
            const raw = String(settings.card_number || "").replace(/[^\d]/g, "");
            const grouped = raw.replace(/(\d{4})(?=\d)/g, "$1-");
            els.cardNumber.textContent = grouped || String(settings.card_number || "—");
            els.cardNumber.dataset.raw = raw;
        }
        if (els.cardHolder) els.cardHolder.textContent = settings.card_holder || "—";
        if (els.instructions) els.instructions.textContent = settings.instructions || "";
    }

    function renderOrder(order) {
        currentOrder = order;
        if (els.orderTitle) els.orderTitle.textContent = order.product_title || "سفارش";
        if (els.orderAmount) els.orderAmount.textContent = formatPrice(order.amount, order.currency);
        if (els.orderStatus) {
            els.orderStatus.textContent = statusLabel(order.status);
            els.orderStatus.dataset.status = order.status || "";
        }
        if (els.orderExpires && order.expires_at) {
            try {
                const d = new Date(order.expires_at);
                els.orderExpires.textContent = d.toLocaleString("fa-IR");
            } catch {
                els.orderExpires.textContent = order.expires_at;
            }
        }
        startCountdown(order.expires_at);

        if (order.status !== "pending_payment") {
            if (els.form) els.form.hidden = true;
            const msg = document.createElement("div");
            msg.className = "pay-notice";
            msg.dataset.kind = order.status === "pending_review" ? "info"
                : order.status === "paid" ? "success"
                : order.status === "rejected" ? "error"
                : "info";
            const labels = {
                pending_review: "این سفارش در انتظار بررسی ادمین است. نتیجه در داشبورد نمایش داده می‌شود.",
                paid: "این سفارش پرداخت‌شده است. می‌توانید فایل را از داشبورد دانلود کنید.",
                rejected: "رسید این سفارش توسط ادمین رد شده است. در صورت نیاز با پشتیبانی تماس بگیرید.",
                expired: "این سفارش منقضی شده است. برای خرید مجدد، به صفحه‌ی محصول بازگردید.",
                cancelled: "این سفارش لغو شده است."
            };
            msg.textContent = labels[order.status] || statusLabel(order.status);
            if (els.content) els.content.appendChild(msg);
            if (els.backToDashboard) els.backToDashboard.hidden = false;
        }
    }

    function validateFields() {
        const tracking = (els.trackingCode?.value || "").trim();
        const card = (els.cardLastFour?.value || "").trim();
        const file = els.receipt?.files?.[0];

        if (tracking.length < 3 || tracking.length > 64) {
            return { ok: false, code: "INVALID_TRACKING_CODE", focus: els.trackingCode };
        }
        if (!/^\d{4}$/.test(card)) {
            return { ok: false, code: "INVALID_CARD_LAST_FOUR", focus: els.cardLastFour };
        }
        if (!file) {
            return { ok: false, code: "RECEIPT_REQUIRED", focus: els.receipt };
        }
        if (file.size > MAX_RECEIPT_BYTES) {
            return { ok: false, code: "RECEIPT_TOO_LARGE", focus: els.receipt };
        }
        if (file.size < 1) {
            return { ok: false, code: "INVALID_RECEIPT", focus: els.receipt };
        }
        const type = (file.type || "").split(";")[0].trim().toLowerCase();
        if (type && !ALLOWED_RECEIPT_TYPES.includes(type)) {
            return { ok: false, code: "INVALID_RECEIPT_TYPE", focus: els.receipt };
        }
        return { ok: true, tracking, card, file };
    }

    function showFormMessage(message, type = "info") {
        if (!els.formMessage) return;
        els.formMessage.textContent = message || "";
        els.formMessage.dataset.type = type;
        els.formMessage.hidden = !message;
    }

    function setSubmitting(busy) {
        if (!els.submitBtn) return;
        if (busy) {
            els.submitBtn.dataset.originalText = els.submitBtn.textContent;
            els.submitBtn.textContent = "در حال ارسال رسید...";
            els.submitBtn.setAttribute("aria-disabled", "true");
        } else {
            els.submitBtn.removeAttribute("aria-disabled");
            if (els.submitBtn.dataset.originalText !== undefined) {
                els.submitBtn.textContent = els.submitBtn.dataset.originalText;
            }
        }
    }

    async function handleSubmit(event) {
        event.preventDefault();
        if (submitting || !currentOrder || currentOrder.status !== "pending_payment") return;

        const v = validateFields();
        if (!v.ok) {
            showFormMessage(getErrorMessage(v.code), "error");
            v.focus?.focus();
            return;
        }

        submitting = true;
        setSubmitting(true);
        showFormMessage("در حال ارسال رسید...");

        try {
            const formData = new FormData();
            formData.append("tracking_code", v.tracking);
            formData.append("card_last_four", v.card);
            formData.append("receipt", v.file, v.file.name);

            const response = await fetch(`${API}/orders/${encodeURIComponent(orderId)}/payment`, {
                method: "POST",
                credentials: "include",
                cache: "no-store",
                body: formData
            });
            const data = await response.json().catch(() => ({}));

            if (!response.ok || !data.success) {
                throw Object.assign(new Error(data.error || "SUBMIT_FAILED"), { code: data.error });
            }

            showFormMessage("رسید با موفقیت ثبت شد. در انتظار بررسی ادمین.", "success");
            if (els.form) els.form.hidden = true;
            if (els.backToDashboard) els.backToDashboard.hidden = false;
            setTimeout(() => {
                window.location.href = `success.html?order_id=${encodeURIComponent(orderId)}`;
            }, 1500);
        } catch (error) {
            console.error("[payment] submit failed:", error);
            showFormMessage(getErrorMessage(error.code), "error");
        } finally {
            submitting = false;
            setSubmitting(false);
        }
    }

    function bindReceiptInput() {
        if (!els.receipt || !els.receiptHint) return;
        els.receipt.addEventListener("change", () => {
            const file = els.receipt.files?.[0];
            if (!file) {
                els.receiptHint.textContent = "حداکثر ۵ مگابایت — JPEG، PNG، WebP یا PDF.";
                els.receiptHint.dataset.kind = "";
                return;
            }
            const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
            const type = (file.type || "").split(";")[0].trim().toLowerCase();
            if (file.size > MAX_RECEIPT_BYTES) {
                els.receiptHint.textContent = `حجم فایل (${persianDigits(sizeMb)} مگابایت) بیش از حد مجاز است.`;
                els.receiptHint.dataset.kind = "error";
            } else if (type && !ALLOWED_RECEIPT_TYPES.includes(type)) {
                els.receiptHint.textContent = "فرمت فایل پشتیبانی نمی‌شود.";
                els.receiptHint.dataset.kind = "error";
            } else {
                els.receiptHint.textContent = `فایل انتخاب‌شده: ${file.name} (${persianDigits(sizeMb)} مگابایت)`;
                els.receiptHint.dataset.kind = "ok";
            }
        });
    }

    function bindCardInput() {
        if (!els.cardLastFour) return;
        els.cardLastFour.addEventListener("input", event => {
            event.target.value = event.target.value.replace(/\D/g, "").slice(0, 4);
        });
    }

    function bindCopyCard() {
        const copyBtn = root.querySelector("#pay-copy-card");
        if (!copyBtn || !els.cardNumber) return;
        copyBtn.addEventListener("click", async () => {
            const raw = els.cardNumber.dataset.raw || els.cardNumber.textContent || "";
            if (!raw) return;
            try {
                await navigator.clipboard.writeText(raw);
                showFormMessage("شماره کارت کپی شد.", "success");
            } catch {
                showFormMessage("کپی خودکار ناموفق بود. شماره را به‌صورت دستی کپی کنید.", "info");
            }
        });
    }

    async function boot() {
        if (!orderId || !/^[a-f0-9-]{36}$/i.test(orderId)) {
            showError("شناسه سفارش در آدرس صفحه وجود ندارد یا معتبر نیست.");
            return;
        }

        show("loading");

        try {
            const authed = await requireAuth();
            if (!authed) return;

            const [order, settings] = await Promise.all([
                loadOrder(),
                loadSettings()
            ]);

            renderOrder(order);
            renderSettings(settings);
            bindReceiptInput();
            bindCardInput();
            bindCopyCard();
            if (els.form) els.form.addEventListener("submit", handleSubmit);
            show("content");
        } catch (error) {
            console.error("[payment] boot failed:", error);
            if (error.code === "UNAUTHENTICATED") {
                const next = encodeURIComponent(`payment.html?order_id=${encodeURIComponent(orderId)}`);
                window.location.href = `login.html?next=${next}`;
                return;
            }
            showError(getErrorMessage(error.code));
        }
    }

    boot();
})();
