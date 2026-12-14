"use strict";

(() => {
    const API = "/api";
    const params = new URLSearchParams(window.location.search);
    const productId = params.get("id");

    const title = document.querySelector(".buybox h1");
    const category = document.querySelector(".b-cat");
    const meta = document.querySelector(".b-meta");
    const priceBox = document.querySelector(".b-price");
    const tabBody = document.querySelector(".tab-body");
    const buyButton = document.querySelector(".btns .btn.block");
    const cartButton = document.querySelector(".btns .btn.ghost");

    let currentProduct = null;
    let submitting = false;

    const statusBox = document.createElement("div");
    statusBox.className = "detail-status";
    statusBox.setAttribute("role", "status");
    statusBox.setAttribute("aria-live", "polite");

    document.querySelector(".buybox").insertBefore(
        statusBox,
        document.querySelector(".btns")
    );

    function showMessage(message, type = "info") {
        statusBox.textContent = message;
        statusBox.dataset.type = type;
        statusBox.hidden = !message;
    }

    function formatPrice(amount, currency, isFree) {
        if (isFree || Number(amount) === 0) {
            return "رایگان";
        }

        const formatted = new Intl.NumberFormat("fa-IR").format(
            Number(amount)
        );

        const currencyNames = {
            IRR: "ریال",
            IRT: "تومان",
            toman: "تومان",
            toman_ir: "تومان"
        };

        const unit = currencyNames[currency] || currency || "";
        return `${formatted} ${unit}`;
    }

    function createDescription(product) {
        tabBody.replaceChildren();

        const heading = document.createElement("h4");
        heading.textContent = "معرفی محصول";

        const paragraph = document.createElement("p");
        paragraph.textContent =
            product.description || "توضیحاتی برای این محصول ثبت نشده است.";

        const versionHeading = document.createElement("h4");
        versionHeading.textContent = "نسخه محصول";

        const version = document.createElement("p");
        version.textContent = product.version || "ثبت نشده";

        tabBody.append(heading, paragraph, versionHeading, version);
    }

    function renderProduct(product) {
        currentProduct = product;

        document.title = `${product.title} — سورس‌مارکت`;
        title.textContent = product.title || "محصول بدون عنوان";
        category.textContent = product.category || "بدون دسته‌بندی";

        meta.replaceChildren();

        const version = document.createElement("span");
        version.className = "item";
        version.textContent = `نسخه: ${product.version || "ثبت نشده"}`;
        meta.appendChild(version);

        priceBox.replaceChildren();

        const price = document.createElement("span");
        price.className = "now";
        price.textContent = formatPrice(
            product.price_amount,
            product.currency,
            Number(product.is_free) === 1
        );

        priceBox.appendChild(price);

        const crumb = document.querySelector(".crumb");
        const lastCrumb = crumb?.lastElementChild;

        if (lastCrumb) {
            lastCrumb.textContent = product.title;
        }

        createDescription(product);

        buyButton.textContent =
            Number(product.is_free) === 1
                ? "دریافت رایگان"
                : "خرید محصول";

        buyButton.insertAdjacentHTML(
            "beforeend",
            ' <svg><use href="#i-cart"></use></svg>'
        );

        buyButton.href = "#";
        buyButton.setAttribute("aria-label", "ثبت سفارش");

        if (cartButton) {
            cartButton.hidden = true;
        }

        showMessage("");
    }

    function getErrorMessage(code) {
        const messages = {
            UNAUTHENTICATED: "برای ثبت سفارش ابتدا باید وارد حساب کاربری شوید.",
            PRODUCT_NOT_AVAILABLE: "این محصول دیگر در دسترس نیست.",
            INVALID_PRODUCT_ID: "شناسه محصول معتبر نیست.",
            SERVICE_NOT_CONFIGURED: "سرویس فروشگاه موقتاً در دسترس نیست."
        };

        return messages[code] || "خطایی در انجام درخواست رخ داد. دوباره تلاش کنید.";
    }

    async function loadProduct() {
        if (!productId || !/^[a-f0-9-]{36}$/i.test(productId)) {
            showMessage("شناسه محصول در آدرس صفحه وجود ندارد یا معتبر نیست.", "error");
            buyButton.hidden = true;
            return;
        }

        try {
            const response = await fetch(
                `${API}/products/${encodeURIComponent(productId)}`,
                {
                    method: "GET",
                    credentials: "include",
                    cache: "no-store"
                }
            );

            const data = await response.json();

            if (!response.ok || !data.success || !data.product) {
                throw new Error(data.error || "PRODUCT_NOT_AVAILABLE");
            }

            renderProduct(data.product);
        } catch (error) {
            console.error("[detail] Product loading failed:", error);

            showMessage(
                error.message === "Failed to fetch"
                    ? "ارتباط با سرور برقرار نشد. اتصال اینترنت را بررسی کنید."
                    : getErrorMessage(error.message),
                "error"
            );

            buyButton.hidden = true;
        }
    }

    async function createOrder() {
        if (!currentProduct || submitting) {
            return;
        }

        submitting = true;
        buyButton.setAttribute("aria-disabled", "true");
        buyButton.textContent = "در حال ثبت سفارش...";
        showMessage("در حال ارتباط با سرور...");

        try {
            const response = await fetch(`${API}/orders`, {
                method: "POST",
                credentials: "include",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    product_id: currentProduct.id
                })
            });

            const data = await response.json();

            if (!response.ok || !data.success || !data.order_id) {
                throw new Error(data.error || "ORDER_FAILED");
            }

            if (data.status === "pending_payment") {
                window.location.href =
                    `payment.html?order_id=${encodeURIComponent(data.order_id)}`;
                return;
            }

            if (data.status === "paid") {
                window.location.href =
                    `dashboard.html?order_id=${encodeURIComponent(data.order_id)}`;
                return;
            }

            throw new Error("ORDER_FAILED");
        } catch (error) {
            console.error("[detail] Order creation failed:", error);

            showMessage(
                getErrorMessage(error.message),
                "error"
            );

            submitting = false;
            buyButton.removeAttribute("aria-disabled");
            buyButton.textContent =
                Number(currentProduct.is_free) === 1
                    ? "دریافت رایگان"
                    : "خرید محصول";
        }
    }

    buyButton.addEventListener("click", event => {
        event.preventDefault();
        createOrder();
    });

    loadProduct();
})();
