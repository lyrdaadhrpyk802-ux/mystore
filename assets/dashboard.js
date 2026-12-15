"use strict";

// ============================================
// assets/dashboard.js - user dashboard (orders + downloads)
// ============================================

(() => {
    const API = "/api";

    const root = document.querySelector("[data-dashboard-page]");
    if (!root) return;

    const els = {
        loading: root.querySelector("#dash-loading"),
        errorBox: root.querySelector("#dash-error"),
        content: root.querySelector("#dash-content"),
        userName: root.querySelector("#dash-user-name"),
        userEmail: root.querySelector("#dash-user-email"),
        userInitial: root.querySelector("#dash-user-initial"),
        statOrders: root.querySelector("#dash-stat-orders"),
        statPaid: root.querySelector("#dash-stat-paid"),
        statPending: root.querySelector("#dash-stat-pending"),
        statDownloads: root.querySelector("#dash-stat-downloads"),
        ordersBody: root.querySelector("#dash-orders-body"),
        ordersEmpty: root.querySelector("#dash-orders-empty"),
        sourcesBody: root.querySelector("#dash-sources-body"),
        sourcesEmpty: root.querySelector("#dash-sources-empty"),
        logoutBtn: root.querySelector("[data-logout]")
    };

    let currentUser = null;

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
            return d.toLocaleDateString("fa-IR");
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
            UNAUTHENTICATED: "ط¨ط±ط§غŒ ظ…ط´ط§ظ‡ط¯ظ‡â€ŒغŒ ظ¾ظ†ظ„ ع©ط§ط±ط¨ط±غŒ ط¨ط§غŒط¯ ظˆط§ط±ط¯ ط´ظˆغŒط¯.",
            SERVICE_NOT_CONFIGURED: "ط³ط±ظˆغŒط³ ظ…ظˆظ‚طھط§ظ‹ ط¯ط± ط¯ط³طھط±ط³ ظ†غŒط³طھ."
        };
        return messages[code] || "ط®ط·ط§غŒغŒ ط¯ط± ط¨ط§ط±ع¯ط°ط§ط±غŒ ط§ط·ظ„ط§ط¹ط§طھ ط±ط® ط¯ط§ط¯. ط¯ظˆط¨ط§ط±ظ‡ طھظ„ط§ط´ ع©ظ†غŒط¯.";
    }

    function statusLabel(status) {
        const map = {
            pending_payment: "ط¯ط± ط§ظ†طھط¸ط§ط± ظ¾ط±ط¯ط§ط®طھ",
            pending_review: "ط¯ط± ط§ظ†طھط¸ط§ط± ط¨ط±ط±ط³غŒ",
            paid: "طھع©ظ…غŒظ„ ط´ط¯ظ‡",
            rejected: "ط±ط¯ ط´ط¯ظ‡",
            expired: "ظ…ظ†ظ‚ط¶غŒ",
            cancelled: "ظ„ط؛ظˆ ط´ط¯ظ‡"
        };
        return map[status] || status || "";
    }

    function statusClass(status) {
        const map = {
            pending_payment: "wait",
            pending_review: "wait",
            paid: "done",
            rejected: "fail",
            expired: "fail",
            cancelled: "fail"
        };
        return map[status] || "wait";
    }

    function shortId(id) {
        if (!id) return "â€”";
        const str = String(id);
        return str.length <= 8 ? str : str.slice(0, 8);
    }

    function categoryIcon(productId) {
        return "#i-box";
    }

    // ===== auth gate =====================================================

    async function loadMe() {
        try {
            const response = await fetch(`${API}/auth/me`, {
                method: "GET",
                credentials: "include",
                cache: "no-store"
            });
            if (response.status === 401) {
                const next = encodeURIComponent("dashboard.html");
                window.location.href = `login.html?next=${next}`;
                return null;
            }
            const data = await response.json().catch(() => ({}));
            if (response.ok && data.success && data.user) {
                return data.user;
            }
            return null;
        } catch (error) {
            console.error("[dashboard] /auth/me failed:", error);
            return null;
        }
    }

    // ===== orders ========================================================

    async function loadOrders() {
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
        return Array.isArray(data.orders) ? data.orders : [];
    }

    // ===== render ========================================================

    function renderUser(user) {
        currentUser = user;
        if (els.userName) els.userName.textContent = user.name || user.email || "ع©ط§ط±ط¨ط±";
        if (els.userEmail) els.userEmail.textContent = user.email || "";
        if (els.userInitial) {
            const initial = (user.name || user.email || "طں").trim().charAt(0).toUpperCase();
            els.userInitial.textContent = initial || "طں";
        }
    }

    function renderStats(orders) {
        const total = orders.length;
        const paid = orders.filter(o => o.status === "paid").length;
        const pending = orders.filter(o =>
            o.status === "pending_payment" || o.status === "pending_review"
        ).length;
        const downloads = orders.reduce((sum, o) => sum + (Number(o.download_count) || 0), 0);

        if (els.statOrders) els.statOrders.textContent = persianDigits(total);
        if (els.statPaid) els.statPaid.textContent = persianDigits(paid);
        if (els.statPending) els.statPending.textContent = persianDigits(pending);
        if (els.statDownloads) els.statDownloads.textContent = persianDigits(downloads);
    }

    function actionButtons(order) {
        const actions = [];

        if (order.status === "pending_payment") {
            actions.push({
                href: `payment.html?order_id=${encodeURIComponent(order.id)}`,
                title: "ظ¾ط±ط¯ط§ط®طھ",
                icon: "#i-wallet",
                cls: "pay"
            });
        }

        if (order.status === "paid") {
            actions.push({
                href: `success.html?order_id=${encodeURIComponent(order.id)}`,
                title: "ط¯ط§ظ†ظ„ظˆط¯",
                icon: "#i-download",
                cls: "dl",
                download: true
            });
        }

        actions.push({
            href: `detail.html?id=${encodeURIComponent(order.product_id || "")}`,
            title: "ظ…ط´ط§ظ‡ط¯ظ‡ ظ…ط­طµظˆظ„",
            icon: "#i-eye",
            cls: "view"
        });

        return actions;
    }

    function renderOrders(orders) {
        if (!els.ordersBody) return;
        els.ordersBody.innerHTML = "";

        if (!orders.length) {
            if (els.ordersEmpty) els.ordersEmpty.hidden = false;
            return;
        }
        if (els.ordersEmpty) els.ordersEmpty.hidden = true;

        for (const order of orders) {
            const tr = document.createElement("tr");

            const tdId = document.createElement("td");
            tdId.textContent = shortId(order.id);
            tr.appendChild(tdId);

            const tdProduct = document.createElement("td");
            const src = document.createElement("div");
            src.className = "src";
            const srcIcon = document.createElement("div");
            srcIcon.className = "t";
            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
            use.setAttribute("href", categoryIcon(order.product_id));
            svg.appendChild(use);
            srcIcon.appendChild(svg);
            const srcInfo = document.createElement("div");
            const srcTitle = document.createElement("b");
            srcTitle.textContent = order.product_title || "ظ…ط­طµظˆظ„";
            const srcSub = document.createElement("small");
            srcSub.textContent = formatDate(order.created_at);
            srcInfo.appendChild(srcTitle);
            srcInfo.appendChild(srcSub);
            src.appendChild(srcIcon);
            src.appendChild(srcInfo);
            tdProduct.appendChild(src);
            tr.appendChild(tdProduct);

            const tdAmount = document.createElement("td");
            const amountB = document.createElement("b");
            amountB.textContent = formatPrice(order.amount, order.currency);
            tdAmount.appendChild(amountB);
            tr.appendChild(tdAmount);

            const tdDate = document.createElement("td");
            tdDate.textContent = formatDate(order.created_at);
            tr.appendChild(tdDate);

            const tdStatus = document.createElement("td");
            const statusSpan = document.createElement("span");
            statusSpan.className = `status ${statusClass(order.status)}`;
            statusSpan.textContent = statusLabel(order.status);
            tdStatus.appendChild(statusSpan);
            tr.appendChild(tdStatus);

            const tdActions = document.createElement("td");
            const actDiv = document.createElement("div");
            actDiv.className = "act";
            for (const action of actionButtons(order)) {
                const btn = document.createElement("button");
                btn.title = action.title;
                const btnSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                const btnUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
                btnUse.setAttribute("href", action.icon);
                btnSvg.appendChild(btnUse);
                btn.appendChild(btnSvg);
                btn.addEventListener("click", () => {
                    window.location.href = action.href;
                });
                actDiv.appendChild(btn);
            }
            tdActions.appendChild(actDiv);
            tr.appendChild(tdActions);

            els.ordersBody.appendChild(tr);
        }
    }

    function renderSources(orders) {
        if (!els.sourcesBody) return;
        els.sourcesBody.innerHTML = "";

        const paidOrders = orders.filter(o => o.status === "paid");

        if (!paidOrders.length) {
            if (els.sourcesEmpty) els.sourcesEmpty.hidden = false;
            return;
        }
        if (els.sourcesEmpty) els.sourcesEmpty.hidden = true;

        for (const order of paidOrders) {
            const article = document.createElement("article");
            article.className = "card";

            const thumb = document.createElement("div");
            thumb.className = "thumb";
            const thumbSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            const thumbUse = document.createElementNS("http://www.w3.org/2000/svg", "use");
            thumbUse.setAttribute("href", categoryIcon(order.product_id));
            thumbSvg.appendChild(thumbUse);
            thumb.appendChild(thumbSvg);
            article.appendChild(thumb);

            const body = document.createElement("div");
            body.className = "body";

            const catMini = document.createElement("span");
            catMini.className = "cat-mini";
            catMini.textContent = "ط³ظپط§ط±ط´ طھع©ظ…غŒظ„â€Œط´ط¯ظ‡";
            body.appendChild(catMini);

            const title = document.createElement("h3");
            title.className = "title";
            title.textContent = order.product_title || "ظ…ط­طµظˆظ„";
            body.appendChild(title);

            const meta = document.createElement("div");
            meta.className = "meta";
            const item = document.createElement("span");
            item.className = "item";
            const dlCount = Number(order.download_count) || 0;
            item.textContent = `ط¯ط§ظ†ظ„ظˆط¯ ${persianDigits(dlCount)} ط¨ط§ط±`;
            meta.appendChild(item);
            body.appendChild(meta);

            const btn = document.createElement("a");
            btn.className = "btn ghost block sm";
            btn.textContent = "ط¯ط§ظ†ظ„ظˆط¯ ظ…ط¬ط¯ط¯";
            btn.href = `success.html?order_id=${encodeURIComponent(order.id)}`;
            body.appendChild(btn);

            article.appendChild(body);
            els.sourcesBody.appendChild(article);
        }
    }

    // ===== logout ========================================================

    async function handleLogout() {
        try {
            await fetch(`${API}/auth/logout`, {
                method: "POST",
                credentials: "include",
                cache: "no-store",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({})
            });
        } catch (error) {
            console.error("[dashboard] logout failed:", error);
        }
        window.location.href = "index.html";
    }

    // ===== boot ==========================================================

    async function boot() {
        show("loading");

        try {
            const user = await loadMe();
            if (!user) {
                const err = new Error("UNAUTHENTICATED");
                err.code = "UNAUTHENTICATED";
                throw err;
            }

            const orders = await loadOrders();

            renderUser(user);
            renderStats(orders);
            renderOrders(orders);
            renderSources(orders);

            if (els.logoutBtn) {
                els.logoutBtn.addEventListener("click", event => {
                    event.preventDefault();
                    handleLogout();
                });
            }

            show("content");
        } catch (error) {
            console.error("[dashboard] boot failed:", error);
            if (error.code === "UNAUTHENTICATED") {
                const next = encodeURIComponent("dashboard.html");
                window.location.href = `login.html?next=${next}`;
                return;
            }
            showError(getErrorMessage(error.code));
        }
    }

    boot();
})();