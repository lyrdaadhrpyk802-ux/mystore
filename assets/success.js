"use strict";

// ============================================
// assets/success.js - order status + download
// ============================================

(() => {
    const API = "/api";

    const params = new URLSearchParams(window.location.search);
    const orderId = params.get("order_id");

    const root = document.querySelector("[data-success-page]");
    if (!root) return;

    const els = {
        loading: root.querySelector("#suc-loading"),
        errorBox: root.querySelector("#suc-error"),
        content: root.querySelector("#suc-content"),
        heading: root.querySelector("#suc-heading"),
        intro: root.querySelector("#suc-intro"),
        orderId: root.querySelector("#suc-order-id"),
        orderDate: root.querySelector("#suc-order-date"),
        orderAmount: root.querySelector("#suc-order-amount"),
        orderStatus: root.querySelector("#suc-order-status"),
        payMethod: root.querySelector("#suc-pay-method"),
        downloadSection: root.querySelector("#suc-download-section"),
        downloadBtn: root.querySelector("#suc-download-btn"),
        downloadCount: root.querySelector("#suc-download-count"),
        lastDownload: root.querySelector("#suc-last-download"),
        notice: root.querySelector("#suc-notice"),
        actions: root.querySelector("#suc-actions"),
        backDashboard: root.querySelector("#suc-back-dashboard")
    };

    let downloading = false;

    function persianDigits(value) {
        const map = ["غ°", "غ±", "غ²", "غ³", "غ´", "غµ", "غ¶", "غ·", "غ¸", "غ¹"];
        return String(value).replace(/\d/g, d => map[Number(d)]);
    }

    function formatPrice(amount, currency) {
        const formatted = new Intl.NumberFormat("fa-IR").format(Number(amount) || 0);
        const currencyNames = { IRR: "ط±غŒط§ظ„", IRT: "طھظˆظ…ط§ظ†", toman: "طھظˆظ…ط§ظ†", toman_ir: "طھظˆظ…ط§ظ†" };
        const unit = currencyNames[currency] || currency || "";
        return `${formatted} ${unit}`;
    }

    function formatDate(value) {
        if (!value) return "â€”";
        try {
            const d = new Date(value);
            if (Number.isNaN(d.getTime())) return value;
            return d.toLocaleString("fa-IR");
        } catch {
            return value;
        }
    }

    function show(view) {
        if (els.loading) els.loading.hidden = view !== "loading";
        if (els.errorBox) els.errorBox.hidden = view !== "error";
        if (els.content) els.content.hidden = view !== "content";
    }

    function showError(message) {
        if (els.errorBox) els.errorBox.textContent = message || "ط®ط·ط§غŒغŒ ط±ط® ط¯ط§ط¯.";
        show("error");
    }

    function getErrorMessage(code) {
        const messages = {
            UNAUTHENTICATED: "ط¨ط±ط§غŒ ط§ط¯ط§ظ…ظ‡ ط¨ط§غŒط¯ ظˆط§ط±ط¯ ط­ط³ط§ط¨ ع©ط§ط±ط¨ط±غŒ ط´ظˆغŒط¯.",
            ORDER_NOT_FOUND: "ط³ظپط§ط±ط´ غŒط§ظپطھ ظ†ط´ط¯.",
            SERVICE_NOT_CONFIGURED: "ط³ط±ظˆغŒط³ ظ…ظˆظ‚طھط§ظ‹ ط¯ط± ط¯ط³طھط±ط³ ظ†غŒط³طھ."
        };
        return messages[code] || "ط®ط·ط§غŒغŒ ط¯ط± ط¨ط§ط±ع¯ط°ط§ط±غŒ ط§ط·ظ„ط§ط¹ط§طھ ط±ط® ط¯ط§ط¯. ط¯ظˆط¨ط§ط±ظ‡ طھظ„ط§ط´ ع©ظ†غŒط¯.";
    }

    function statusLabel(status) {
        const map = {
            pending_payment: "ط¯ط± ط§ظ†طھط¸ط§ط± ظ¾ط±ط¯ط§ط®طھ",
            pending_review: "ط¯ط± ط§ظ†طھط¸ط§ط± ط¨ط±ط±ط³غŒ ط§ط¯ظ…غŒظ†",
            paid: "طھط£غŒغŒط¯ ط´ط¯ظ‡ â€” ط¢ظ…ط§ط¯ظ‡ ط¯ط§ظ†ظ„ظˆط¯",
            rejected: "ط±ط¯ ط´ط¯ظ‡",
            expired: "ظ…ظ†ظ‚ط¶غŒ",
            cancelled: "ظ„ط؛ظˆ ط´ط¯ظ‡"
        };
        return map[status] || status || "";
    }

    function shortId(id) {
        if (!id) return "â€”";
        const str = String(id);
        return str.length <= 8 ? str : str.slice(0, 8);
    }

    // ===== auth gate =====================================================

    async function requireAuth() {
        try {
            const response = await fetch(`${API}/auth/me`, {
                method: "GET",
                credentials: "include",
                cache: "no-store"
            });
            if (response.status === 401) {
                const next = encodeURIComponent(`success.html?order_id=${encodeURIComponent(orderId)}`);
                window.location.href = `login.html?next=${next}`;
                return false;
            }
            return true;
        } catch (error) {
            console.error("[success] auth check failed:", error);
            return true;
        }
    }

    // ===== load order ====================================================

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

    // ===== render ========================================================

    function renderNotice(order) {
        if (!els.notice) return;
        const notices = {
            pending_payment: {
                kind: "wait",
                text: "ط±ط³غŒط¯ ط§غŒظ† ط³ظپط§ط±ط´ ظ‡ظ†ظˆط² ط§ط±ط³ط§ظ„ ظ†ط´ط¯ظ‡ ط§ط³طھ. ط¨ط±ط§غŒ ط§ط¯ط§ظ…ظ‡طŒ ط¨ظ‡ طµظپط­ظ‡â€ŒغŒ ظ¾ط±ط¯ط§ط®طھ ط¨ط±ظˆغŒط¯."
            },
            pending_review: {
                kind: "info",
                text: "ط±ط³غŒط¯ ط´ظ…ط§ ط«ط¨طھ ط´ط¯ ظˆ ط¯ط± ط§ظ†طھط¸ط§ط± طھط£غŒغŒط¯ ط§ط¯ظ…غŒظ† ط§ط³طھ. ظ¾ط³ ط§ط² طھط£غŒغŒط¯طŒ ظپط§غŒظ„ ظ‚ط§ط¨ظ„ ط¯ط§ظ†ظ„ظˆط¯ ط®ظˆط§ظ‡ط¯ ط´ط¯."
            },
            paid: {
                kind: "success",
                text: "ط³ظپط§ط±ط´ ط´ظ…ط§ طھط£غŒغŒط¯ ط´ط¯ظ‡ ط§ط³طھ. ظ…غŒâ€Œطھظˆط§ظ†غŒط¯ ظپط§غŒظ„ ط³ظˆط±ط³ ط±ط§ ط¯ط§ظ†ظ„ظˆط¯ ع©ظ†غŒط¯."
            },
            rejected: {
                kind: "error",
                text: "ط±ط³غŒط¯ ط§غŒظ† ط³ظپط§ط±ط´ طھظˆط³ط· ط§ط¯ظ…غŒظ† ط±ط¯ ط´ط¯ظ‡ ط§ط³طھ. ط¯ط± طµظˆط±طھ ظ†غŒط§ط² ط¨ط§ ظ¾ط´طھغŒط¨ط§ظ†غŒ طھظ…ط§ط³ ط¨ع¯غŒط±غŒط¯."
            },
            expired: {
                kind: "error",
                text: "ط§غŒظ† ط³ظپط§ط±ط´ ظ…ظ†ظ‚ط¶غŒ ط´ط¯ظ‡ ط§ط³طھ. ط¨ط±ط§غŒ ط®ط±غŒط¯ ظ…ط¬ط¯ط¯طŒ ط¨ظ‡ طµظپط­ظ‡â€ŒغŒ ظ…ط­طµظˆظ„ ط¨ط§ط²ع¯ط±ط¯غŒط¯."
            },
            cancelled: {
                kind: "error",
                text: "ط§غŒظ† ط³ظپط§ط±ط´ ظ„ط؛ظˆ ط´ط¯ظ‡ ط§ط³طھ."
            }
        };
        const n = notices[order.status];
        if (!n) {
            els.notice.hidden = true;
            return;
        }
        els.notice.dataset.kind = n.kind;
        els.notice.textContent = n.text;
        els.notice.hidden = false;
    }

    function renderHeading(order) {
        if (els.heading) {
            els.heading.textContent = order.status === "paid"
                ? "ط³ظپط§ط±ط´ ط´ظ…ط§ ط¨ط§ ظ…ظˆظپظ‚غŒطھ ط«ط¨طھ ط´ط¯"
                : order.status === "pending_review"
                    ? "ط±ط³غŒط¯ ط´ظ…ط§ ط«ط¨طھ ط´ط¯"
                    : "ظˆط¶ط¹غŒطھ ط³ظپط§ط±ط´";
        }
        if (els.intro) {
            els.intro.textContent = order.status === "paid"
                ? "ط³ظپط§ط±ط´ ط´ظ…ط§ ظپط¹ط§ظ„ ط´ط¯ظ‡ ظˆ ظ„غŒظ†ع© ط¯ط§ظ†ظ„ظˆط¯ ط³ظˆط±ط³ ط¯ط± ط¯ط³طھط±ط³ ط§ط³طھ."
                : order.status === "pending_review"
                    ? "ط³ظپط§ط±ط´ ط¯ط± ط§ظ†طھط¸ط§ط± طھط£غŒغŒط¯ ط§ط¯ظ…غŒظ† ط§ط³طھ. ظ¾ط³ ط§ط² طھط£غŒغŒط¯طŒ ظ„غŒظ†ع© ط¯ط§ظ†ظ„ظˆط¯ ظپط¹ط§ظ„ ظ…غŒâ€Œط´ظˆط¯."
                    : "ظˆط¶ط¹غŒطھ ظپط¹ظ„غŒ ط³ظپط§ط±ط´ ط´ظ…ط§ ط¯ط± ط²غŒط± ظ†ظ…ط§غŒط´ ط¯ط§ط¯ظ‡ ط´ط¯ظ‡ ط§ط³طھ.";
        }
    }

    function renderOrder(order) {
        if (els.orderId) els.orderId.textContent = shortId(order.id);
        if (els.orderDate) els.orderDate.textContent = formatDate(order.created_at);
        if (els.orderAmount) els.orderAmount.textContent = formatPrice(order.amount, order.currency);
        if (els.orderStatus) {
            els.orderStatus.textContent = statusLabel(order.status);
            els.orderStatus.dataset.status = order.status || "";
        }
        if (els.payMethod) {
            if (order.card_last_four) {
                els.payMethod.textContent = `ع©ط§ط±طھâ€Œط¨ظ‡â€Œع©ط§ط±طھ (غ´ ط±ظ‚ظ… ط¢ط®ط±: ${persianDigits(order.card_last_four)})`;
            } else {
                els.payMethod.textContent = "ع©ط§ط±طھâ€Œط¨ظ‡â€Œع©ط§ط±طھ";
            }
        }

        renderHeading(order);
        renderNotice(order);

        if (order.status === "paid") {
            if (els.downloadSection) els.downloadSection.hidden = false;
            if (els.downloadCount) {
                const c = Number(order.download_count) || 0;
                els.downloadCount.textContent = persianDigits(c);
            }
            if (els.lastDownload) {
                els.lastDownload.textContent = order.last_download_at
                    ? formatDate(order.last_download_at)
                    : "ظ‡ظ†ظˆط² ط¯ط§ظ†ظ„ظˆط¯ ظ†ط´ط¯ظ‡ ط§ط³طھ.";
            }
            if (els.actions) els.actions.hidden = false;
            if (els.backDashboard) els.backDashboard.hidden = false;
        } else {
            if (els.downloadSection) els.downloadSection.hidden = true;
            if (els.actions) els.actions.hidden = false;
            if (els.backDashboard) els.backDashboard.hidden = false;
        }

        // pending_payment â†’ suggest payment
        if (order.status === "pending_payment") {
            const payLink = document.createElement("a");
            payLink.className = "btn";
            payLink.href = `payment.html?order_id=${encodeURIComponent(order.id)}`;
            payLink.textContent = "ط±ظپطھظ† ط¨ظ‡ ظ¾ط±ط¯ط§ط®طھ";
            if (els.actions) els.actions.appendChild(payLink);
        }
    }

    // ===== download ======================================================

    function triggerDownload() {
        if (downloading || !orderId) return;
        downloading = true;
        if (els.downloadBtn) {
            els.downloadBtn.dataset.originalText = els.downloadBtn.textContent;
            els.downloadBtn.textContent = "ط¯ط± ط­ط§ظ„ ط¢ظ…ط§ط¯ظ‡â€Œط³ط§ط²غŒ ط¯ط§ظ†ظ„ظˆط¯...";
            els.downloadBtn.setAttribute("aria-disabled", "true");
        }

        // Use programmatic anchor to trigger the binary download.
        // The endpoint returns Content-Disposition: attachment, so the browser
        // will download the file rather than navigating away.
        const a = document.createElement("a");
        a.href = `${API}/downloads/${encodeURIComponent(orderId)}`;
        a.rel = "noopener";
        // Append to allow click in some browsers, then remove.
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        // Reset state after a short delay so the user can re-download if needed.
        setTimeout(() => {
            downloading = false;
            if (els.downloadBtn) {
                els.downloadBtn.removeAttribute("aria-disabled");
                if (els.downloadBtn.dataset.originalText !== undefined) {
                    els.downloadBtn.textContent = els.downloadBtn.dataset.originalText;
                }
            }
            // Reload order data to refresh download_count.
            setTimeout(boot, 2000);
        }, 3000);
    }

    // ===== boot ==========================================================

    async function boot() {
        if (!orderId || !/^[a-f0-9-]{36}$/i.test(orderId)) {
            showError("ط´ظ†ط§ط³ظ‡ ط³ظپط§ط±ط´ ط¯ط± ط¢ط¯ط±ط³ طµظپط­ظ‡ ظˆط¬ظˆط¯ ظ†ط¯ط§ط±ط¯ غŒط§ ظ…ط¹طھط¨ط± ظ†غŒط³طھ.");
            return;
        }

        show("loading");

        try {
            const authed = await requireAuth();
            if (!authed) return;

            const order = await loadOrder();
            renderOrder(order);

            if (els.downloadBtn && order.status === "paid") {
                els.downloadBtn.addEventListener("click", event => {
                    event.preventDefault();
                    triggerDownload();
                });
            }

            show("content");
        } catch (error) {
            console.error("[success] boot failed:", error);
            if (error.code === "UNAUTHENTICATED") {
                const next = encodeURIComponent(`success.html?order_id=${encodeURIComponent(orderId)}`);
                window.location.href = `login.html?next=${next}`;
                return;
            }
            showError(getErrorMessage(error.code));
        }
    }

    boot();
})();