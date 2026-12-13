(() => {
    "use strict";

    const API = "/api/admin/dashboard";
    const number = new Intl.NumberFormat("fa-IR");
    const dateTime = new Intl.DateTimeFormat("fa-IR", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "UTC"
    });

    function el(tag, className, value) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (value !== undefined) node.textContent = String(value);
        return node;
    }

    function money(value, currency) {
        return `${number.format(Number(value || 0))} ${currency || ""}`.trim();
    }

    function date(value) {
        if (!value) return "—";
        const normalized = value.includes("T") ? value : value.replace(" ", "T") + "Z";
        const parsed = new Date(normalized);
        return Number.isNaN(parsed.getTime()) ? "—" : dateTime.format(parsed);
    }

    function setStats(data) {
        const cards = document.querySelectorAll(".stats .stat");
        if (cards.length < 4) return;

        const revenue = data.revenue_today || [];
        const revenueText = revenue.length
            ? revenue.map(item => money(item.total, item.currency)).join(" / ")
            : "۰";

        const values = [
            revenueText,
            number.format(data.orders_today || 0),
            number.format(data.active_users || 0),
            number.format(data.published_products || 0)
        ];

        cards.forEach((card, index) => {
            const value = card.querySelector(".val");
            const trend = card.querySelector(".trend");
            if (value) value.textContent = values[index];
            if (trend) trend.textContent = "اطلاعات واقعی";
        });
    }

    function setChart(rows) {
        const card = document.querySelectorAll(".dash-main > .dash-card")[0];
        if (!card) return;

        const head = card.querySelector(".head");
        const chart = card.querySelector("div[style*='height:180px']");
        if (!chart) return;

        const grouped = new Map();
        (rows || []).forEach(row => {
            const key = row.day;
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key).push(row);
        });

        const days = [];
        const now = new Date();
        for (let i = 6; i >= 0; i--) {
            const d = new Date(Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                now.getUTCDate() - i
            ));
            days.push(d.toISOString().slice(0, 10));
        }

        const values = days.map(day => ({
            day,
            currencies: grouped.get(day) || []
        }));

        const totals = values.map(item =>
            item.currencies.reduce((sum, row) => sum + Number(row.total || 0), 0)
        );
        const max = Math.max(...totals, 1);

        chart.replaceChildren();

        values.forEach((item, index) => {
            const total = totals[index];
            const column = el("div");
            column.style.cssText =
                "display:flex;flex-direction:column;align-items:center;gap:6px;flex:1;min-width:0";

            const label = el("span", "", item.currencies.length
                ? item.currencies.map(row => money(row.total, row.currency)).join(" / ")
                : "۰");
            label.style.cssText = "font-size:10px;color:var(--ink-soft);text-align:center";

            const bar = el("div");
            bar.style.cssText =
                `width:100%;height:${total ? Math.max(3, total / max * 100) : 2}%;min-height:2px;max-height:100%;background:var(--red);border-radius:8px 8px 0 0`;

            const day = el("span", "", new Intl.DateTimeFormat("fa-IR", {
                weekday: "short",
                timeZone: "UTC"
            }).format(new Date(item.day + "T12:00:00Z")));
            day.style.fontSize = "11px";

            column.append(label, bar, day);
            chart.append(column);
        });
    }

    function setPending(rows) {
        const card = document.querySelectorAll(".dash-main > .dash-card")[1];
        const tbody = card?.querySelector("tbody");
        if (!tbody) return;

        tbody.replaceChildren();

        if (!rows.length) {
            const tr = el("tr");
            const td = el("td", "", "سفارشی در انتظار بررسی وجود ندارد.");
            td.colSpan = 8;
            tr.append(td);
            tbody.append(tr);
            return;
        }

        rows.forEach(row => {
            const tr = el("tr");
            const cells = [
                `SM-${String(row.id).slice(0, 8)}`,
                row.user_name || row.user_email,
                row.product_title,
                money(row.amount, row.currency),
                row.card_last_four || "—",
                date(row.payment_created_at),
                "در انتظار"
            ];

            cells.forEach(value => tr.append(el("td", "", value)));

            const action = el("td", "", "در فاز بعد");
            tr.append(action);
            tbody.append(tr);
        });
    }

    function setProducts(rows) {
        const card = document.querySelectorAll(".dash-main > .dash-card")[2];
        const tbody = card?.querySelector("tbody");
        if (!tbody) return;

        tbody.replaceChildren();

        if (!rows.length) {
            const tr = el("tr");
            const td = el("td", "", "هنوز سورسی ثبت نشده است.");
            td.colSpan = 7;
            tr.append(td);
            tbody.append(tr);
            return;
        }

        rows.forEach(row => {
            const tr = el("tr");
            const source = el("td");
            const wrapper = el("div", "src");
            const title = el("b", "", row.title);
            const id = el("small", "", `ID: ${row.id}`);
            const info = el("div");
            info.append(title, id);
            wrapper.append(info);
            source.append(wrapper);

            tr.append(
                source,
                el("td", "", row.category),
                el("td", "", money(row.price_amount, row.currency)),
                el("td", "", number.format(row.sales || 0)),
                el("td", "", "—"),
                el("td", "", row.status === "published" ? "منتشرشده" :
                    row.status === "draft" ? "پیش‌نویس" : "غیرفعال"),
                el("td", "", "—")
            );
            tbody.append(tr);
        });
    }

    function setUsers(rows) {
        const card = document.querySelectorAll(".dash-main > .dash-card")[3];
        const tbody = card?.querySelector("tbody");
        if (!tbody) return;

        tbody.replaceChildren();

        if (!rows.length) {
            const tr = el("tr");
            const td = el("td", "", "هنوز کاربری ثبت نشده است.");
            td.colSpan = 7;
            tr.append(td);
            tbody.append(tr);
            return;
        }

        rows.forEach(row => {
            const tr = el("tr");
            const user = el("td");
            const wrapper = el("div", "src");
            const avatar = el("div", "t", (row.name || row.email || "?").slice(0, 1));
            const info = el("div");
            info.append(
                el("b", "", row.name || "بدون نام"),
                el("small", "", row.id)
            );
            wrapper.append(avatar, info);
            user.append(wrapper);

            tr.append(
                user,
                el("td", "", row.email),
                el("td", "", number.format(row.purchase_count || 0)),
                el("td", "", "—"),
                el("td", "", date(row.created_at)),
                el("td", "", row.status === "active" ? "فعال" : "معلق"),
                el("td", "", "—")
            );
            tbody.append(tr);
        });
    }

    function showError(message) {
        let box = document.getElementById("admin-dashboard-error");
        if (!box) {
            box = el("div");
            box.id = "admin-dashboard-error";
            box.style.cssText =
                "margin:12px 0;padding:12px;border-radius:10px;background:var(--red-soft);color:var(--red)";
            document.querySelector(".dash-main")?.prepend(box);
        }
        box.textContent = message;
    }

    async function loadDashboard() {
        try {
            const response = await fetch(API, {
                method: "GET",
                credentials: "include",
                headers: { "Accept": "application/json" },
                cache: "no-store"
            });

            const data = await response.json();

            if (response.status === 401) {
                showError("نشست مدیریت معتبر نیست. ابتدا وارد حساب مدیر شوید.");
                return;
            }

            if (!response.ok || !data.success) {
                throw new Error("دریافت اطلاعات داشبورد ناموفق بود.");
            }

            setStats(data.stats || {});
            setChart(data.sales_by_day || []);
            setPending(data.pending_orders || []);
            // Product management is rendered by admin-products.js.
            setUsers(data.recent_users || []);

            const adminName = document.querySelector(".dash-user b");
            if (adminName && data.admin?.name) {
                adminName.textContent = data.admin.name;
            }

            const topbar = document.querySelector(".topbar .wrap span:last-child");
            if (topbar) {
                topbar.textContent = `آخرین بروزرسانی: ${date(data.generated_at)}`;
            }

            document.getElementById("admin-dashboard-error")?.remove();
        } catch {
            showError("ارتباط با سرور برقرار نشد. اتصال اینترنت و وضعیت API را بررسی کنید.");
        }
    }

    document.addEventListener("DOMContentLoaded", loadDashboard);
})();
