(() => {
    "use strict";

    const API = "/api/admin/products";
    const $ = (selector) => document.querySelector(selector);
    const number = new Intl.NumberFormat("fa-IR");
    let products = [];
    let categories = [];

    const el = (tag, cls, value) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (value !== undefined) node.textContent = String(value);
        return node;
    };

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "include",
            cache: "no-store",
            ...options,
            headers: {
                Accept: "application/json",
                ...(options.body ? { "Content-Type": "application/json" } : {}),
                ...options.headers
            }
        });

        const data = await response.json().catch(() => ({}));

        if (response.status === 401) {
            throw new Error("نشست مدیریت منقضی شده است. دوباره وارد شوید.");
        }

        if (!response.ok || !data.success) {
            const errors = {
                PRODUCT_HAS_HISTORY: "این محصول سابقه سفارش یا دانلود دارد؛ امکان حذف آن نیست. غیرفعالش کنید.",
                INVALID_PRODUCT: "اطلاعات محصول معتبر نیست.",
                PRODUCT_NOT_FOUND: "محصول پیدا نشد."
            };
            throw new Error(errors[data.error] || data.message || "عملیات ناموفق بود.");
        }

        return data;
    }

    function message(text, error = false) {
        let box = $("#product-message");
        if (!box) {
            box = el("div");
            box.id = "product-message";
            box.style.cssText = "padding:12px;margin:12px 0;border-radius:9px";
            $("#product-manager")?.prepend(box);
        }
        box.textContent = text;
        box.style.background = error ? "var(--red-soft)" : "#e7f7ec";
        box.style.color = error ? "var(--red)" : "var(--green)";
    }

    function button(label, action, danger = false) {
        const b = el("button", "pm-action", label);
        b.type = "button";
        if (danger) b.classList.add("danger");
        b.addEventListener("click", action);
        return b;
    }

    function render() {
        const tbody = $("#product-rows");
        if (!tbody) return;
        tbody.replaceChildren();

        const search = ($("#product-search")?.value || "").trim().toLowerCase();
        const category = $("#product-category")?.value || "";
        const status = $("#product-status")?.value || "";

        const filtered = products.filter(p =>
            (!search || `${p.title} ${p.description}`.toLowerCase().includes(search)) &&
            (!category || p.category === category) &&
            (!status || p.status === status)
        );

        if (!filtered.length) {
            const tr = el("tr");
            const td = el("td", "", "محصولی با این مشخصات پیدا نشد.");
            td.colSpan = 7;
            tr.append(td);
            tbody.append(tr);
            return;
        }

        filtered.forEach(p => {
            const tr = el("tr");
            const info = el("td");
            const title = el("b", "", p.title);
            const id = el("small", "", `ID: ${p.id}`);
            info.append(title, document.createElement("br"), id);

            const price = p.is_free
                ? "رایگان"
                : `${number.format(p.price_amount)} ${p.currency}`;

            const statusNames = {
                published: "منتشرشده",
                draft: "پیش‌نویس",
                disabled: "غیرفعال"
            };

            const statusCell = el("td");
            const badge = el("span", "status " +
                (p.status === "published" ? "done" :
                    p.status === "draft" ? "wait" : "fail"),
                statusNames[p.status] || p.status);
            statusCell.append(badge);

            const actions = el("td");
            const actionBox = el("div", "pm-actions");

            actionBox.append(
                button("ویرایش", () => openForm(p)),
                p.status === "published"
                    ? button("غیرفعال‌سازی", () => changeStatus(p, "disable"))
                    : button("انتشار", () => changeStatus(p, "publish")),
                button("حذف", () => removeProduct(p), true)
            );

            actions.append(actionBox);

            tr.append(
                info,
                el("td", "", p.category),
                el("td", "", price),
                el("td", "", number.format(p.sales || 0)),
                el("td", "", p.version || "—"),
                statusCell,
                actions
            );
            tbody.append(tr);
        });
    }

    function renderCategories() {
        const select = $("#product-category");
        if (!select) return;

        const current = select.value;
        select.replaceChildren(el("option", "", "همه دسته‌ها"));
        select.options[0].value = "";

        categories.forEach(category => {
            const option = el("option", "", category);
            option.value = category;
            select.append(option);
        });

        select.value = current;
    }

    async function loadProducts() {
        try {
            const data = await request(API);
            products = data.products || [];
            categories = data.categories || [];
            renderCategories();
            render();
        } catch (error) {
            message(error.message, true);
        }
    }

    function openForm(product = null) {
        const form = $("#product-form");
        form.reset();
        $("#product-id").value = product?.id || "";
        $("#product-modal-title").textContent =
            product ? "ویرایش محصول" : "افزودن محصول";

        $("#p-title").value = product?.title || "";
        $("#p-description").value = product?.description || "";
        $("#p-category").value = product?.category || "";
        $("#p-price").value = product?.price_amount ?? 0;
        $("#p-currency").value = product?.currency || "IRR";
        $("#p-free").checked = Boolean(product?.is_free);
        $("#p-version").value = product?.version || "";

        $("#p-price").disabled = Boolean(product?.is_free);
        $("#product-dialog").showModal();
    }

    async function saveProduct(event) {
        event.preventDefault();

        const id = $("#product-id").value;
        const isFree = $("#p-free").checked;

        const payload = {
            title: $("#p-title").value.trim(),
            description: $("#p-description").value.trim(),
            category: $("#p-category").value.trim(),
            price_amount: isFree ? 0 : Number($("#p-price").value),
            currency: $("#p-currency").value.trim().toUpperCase(),
            is_free: isFree,
            version: $("#p-version").value.trim()
        };

        if (!payload.title || !payload.description ||
            !payload.category || !payload.currency) {
            message("تمام فیلدهای ضروری را تکمیل کنید.", true);
            return;
        }

        if (!Number.isSafeInteger(payload.price_amount) ||
            payload.price_amount < 0) {
            message("قیمت باید یک عدد صحیح و غیرمنفی باشد.", true);
            return;
        }

        try {
            await request(id ? `${API}/${encodeURIComponent(id)}` : API, {
                method: id ? "PATCH" : "POST",
                body: JSON.stringify(payload)
            });

            $("#product-dialog").close();
            message(id ? "محصول ویرایش شد." : "محصول ثبت شد.");
            await loadProducts();
        } catch (error) {
            message(error.message, true);
        }
    }

    async function changeStatus(product, action) {
        const label = action === "publish" ? "انتشار" : "غیرفعال‌سازی";
        if (!confirm(`${label} محصول «${product.title}»؟`)) return;

        try {
            await request(`${API}/${encodeURIComponent(product.id)}/${action}`, {
                method: "POST",
                body: JSON.stringify({})
            });
            message("وضعیت محصول تغییر کرد.");
            await loadProducts();
        } catch (error) {
            message(error.message, true);
        }
    }

    async function removeProduct(product) {
        if (!confirm(`محصول «${product.title}» حذف شود؟`)) return;

        try {
            await request(`${API}/${encodeURIComponent(product.id)}`, {
                method: "DELETE"
            });
            message("محصول حذف شد.");
            await loadProducts();
        } catch (error) {
            message(error.message, true);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        $("#product-add")?.addEventListener("click", () => openForm());
        $("#product-form")?.addEventListener("submit", saveProduct);
        $("#product-search")?.addEventListener("input", render);
        $("#product-category")?.addEventListener("change", render);
        $("#product-status")?.addEventListener("change", render);

        $("#p-free")?.addEventListener("change", event => {
            $("#p-price").disabled = event.target.checked;
            if (event.target.checked) $("#p-price").value = 0;
        });

        $("#product-cancel")?.addEventListener("click", () => {
            $("#product-dialog").close();
        });

        loadProducts();
    });
})();
