// ============================================
// assets/admin-orders.js - Admin Order Management
// ============================================

(() => {
    "use strict";

    const rows = document.getElementById("orders-rows");
    const statusFilter = document.getElementById("orders-status");
    const refreshButton = document.getElementById("orders-refresh");
    const message = document.getElementById("orders-message");

    if (!rows || !statusFilter || !refreshButton || !message) return;

    const labels = {
        pending_payment: "در انتظار پرداخت",
        pending_review: "در انتظار بررسی",
        paid: "پرداخت‌شده",
        rejected: "ردشده",
        cancelled: "لغوشده"
    };

    const formatAmount = (amount, currency) => {
        const value = Number(amount || 0).toLocaleString("fa-IR");
        return `${value} ${String(currency || "")}`;
    };

    const cell = (value) => {
        const td = document.createElement("td");
        td.textContent = value == null || value === "" ? "—" : String(value);
        return td;
    };

    const button = (label, action, id) => {
        const element = document.createElement("button");
        element.type = "button";
        element.textContent = label;
        element.dataset.action = action;
        element.dataset.id = id;
        return element;
    };

    function showMessage(text, isError = false) {
        message.textContent = text;
        message.style.color = isError ? "var(--red)" : "var(--ink-soft)";
    }

    async function request(path, options = {}) {
        const response = await fetch(path, {
            credentials: "include",
            cache: "no-store",
            ...options,
            headers: {
                ...(options.body ? { "Content-Type": "application/json" } : {}),
                ...(options.headers || {})
            }
        });

        let data;
        try {
            data = await response.json();
        } catch {
            throw new Error("پاسخ سرور معتبر نیست.");
        }

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error("نشست مدیریت منقضی شده است. دوباره وارد شوید.");
            }
            throw new Error(data.error || "خطا در ارتباط با سرور.");
        }

        return data;
    }

    function createDetailsDialog() {
        let dialog = document.getElementById("orders-detail");

        if (dialog) return dialog;

        dialog = document.createElement("div");
        dialog.id = "orders-detail";
        dialog.className = "orders-detail";

        const card = document.createElement("div");
        card.className = "orders-detail-card";

        const title = document.createElement("h3");
        title.textContent = "جزئیات سفارش";

        const content = document.createElement("div");
        content.id = "orders-detail-content";

        const close = document.createElement("button");
        close.type = "button";
        close.className = "btn";
        close.textContent = "بستن";
        close.addEventListener("click", () => {
            dialog.classList.remove("open");
        });

        card.append(title, content, close);
        dialog.append(card);
        dialog.addEventListener("click", event => {
            if (event.target === dialog) dialog.classList.remove("open");
        });

        document.body.append(dialog);
        return dialog;
    }

    function showDetails(order) {
        const dialog = createDetailsDialog();
        const content = dialog.querySelector("#orders-detail-content");
        content.replaceChildren();

        const fields = [
            ["شناسه سفارش", order.id],
            ["نام کاربر", order.name],
            ["ایمیل", order.email],
            ["محصول", order.product_title],
            ["مبلغ", formatAmount(order.amount, order.currency)],
            ["وضعیت سفارش", labels[order.status] || order.status],
            ["کد پیگیری", order.tracking_code],
            ["چهار رقم آخر کارت", order.card_last_four],
            ["زمان پرداخت", order.paid_at],
            ["وضعیت پرداخت", order.payment_status],
            ["یادداشت مدیر", order.admin_note],
            ["تاریخ ثبت", order.created_at]
        ];

        for (const [label, value] of fields) {
            const paragraph = document.createElement("p");
            const strong = document.createElement("strong");
            strong.textContent = `${label}: `;
            const span = document.createElement("span");
            span.textContent = value == null || value === "" ? "—" : String(value);
            paragraph.append(strong, span);
            content.append(paragraph);
        }

        dialog.classList.add("open");
    }

    function renderOrders(orders) {
        rows.replaceChildren();

        if (!orders.length) {
            rows.append(cell("سفارشی وجود ندارد."));
            return;
        }

        for (const order of orders) {
            const tr = document.createElement("tr");

            tr.append(
                cell(order.id.slice(0, 8)),
                cell(order.name || order.email),
                cell(order.product_title),
                cell(formatAmount(order.amount, order.currency)),
                cell(order.tracking_code),
                cell(labels[order.status] || order.status)
            );

            const actions = document.createElement("td");
            const group = document.createElement("div");
            group.className = "orders-actions";

            group.append(button("جزئیات", "details", order.id));

            if (order.status === "pending_review") {
                group.append(
                    button("تأیید", "approve", order.id),
                    button("رد", "reject", order.id)
                );
            }

            actions.append(group);
            tr.append(actions);
            rows.append(tr);
        }
    }

    async function loadOrders() {
        refreshButton.disabled = true;
        showMessage("در حال دریافت سفارش‌ها...");

        try {
            const status = statusFilter.value;
            const query = status ? `?status=${encodeURIComponent(status)}` : "";
            const data = await request(`/api/admin/orders${query}`);

            renderOrders(data.orders || []);
            showMessage(`${(data.orders || []).length.toLocaleString("fa-IR")} سفارش دریافت شد.`);
        } catch (error) {
            rows.replaceChildren();
            const tr = document.createElement("tr");
            tr.append(cell(error.message));
            rows.append(tr);
            showMessage(error.message, true);
        } finally {
            refreshButton.disabled = false;
        }
    }

    async function handleAction(action, id) {
        if (action === "details") {
            try {
                const data = await request(`/api/admin/orders/${id}`);
                showDetails(data.order);
            } catch (error) {
                showMessage(error.message, true);
            }
            return;
        }

        const isApprove = action === "approve";
        const confirmation = isApprove
            ? "از تأیید پرداخت و فعال‌شدن دسترسی دانلود مطمئن هستید؟"
            : "از رد پرداخت این سفارش مطمئن هستید؟";

        if (!window.confirm(confirmation)) return;

        const adminNote = window.prompt("یادداشت مدیر (اختیاری):", "");
        if (adminNote === null) return;

        try {
            await request(`/api/admin/orders/${id}/${action}`, {
                method: "POST",
                body: JSON.stringify({ admin_note: adminNote })
            });

            showMessage(isApprove ? "پرداخت تأیید شد." : "پرداخت رد شد.");
            await loadOrders();
        } catch (error) {
            showMessage(error.message, true);
        }
    }

    rows.addEventListener("click", event => {
        const target = event.target.closest("button[data-action]");
        if (!target) return;

        handleAction(target.dataset.action, target.dataset.id);
    });

    refreshButton.addEventListener("click", loadOrders);
    statusFilter.addEventListener("change", loadOrders);

    loadOrders();
})();
