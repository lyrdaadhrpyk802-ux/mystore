// ============================================
// backend/src/storage.js - Private Tigris S3 storage
// ============================================

const encoder = new TextEncoder();

function hex(bytes) {
    return [...new Uint8Array(bytes)]
        .map(value => value.toString(16).padStart(2, "0"))
        .join("");
}

async function sha256(data) {
    return hex(await crypto.subtle.digest("SHA-256", data));
}

async function hmac(key, value) {
    const imported = await crypto.subtle.importKey(
        "raw",
        key,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );

    return new Uint8Array(
        await crypto.subtle.sign("HMAC", imported, encoder.encode(value))
    );
}

function encodePath(value) {
    return value.split("/").map(segment =>
        encodeURIComponent(segment).replace(/[!'()*]/g, char =>
            "%" + char.charCodeAt(0).toString(16).toUpperCase()
        )
    ).join("/");
}

function timestamp(date = new Date()) {
    return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

async function signingKey(secret, date, region, service) {
    const dateKey = await hmac(encoder.encode("AWS4" + secret), date);
    const regionKey = await hmac(dateKey, region);
    const serviceKey = await hmac(regionKey, service);
    return hmac(serviceKey, "aws4_request");
}

function getConfig(env) {
    const accessKey = env.TIGRIS_ACCESS_KEY_ID;
    const secretKey = env.TIGRIS_SECRET_ACCESS_KEY;
    const bucket = env.TIGRIS_BUCKET;
    const endpoint = env.TIGRIS_ENDPOINT || "https://t3.storage.dev";

    if (!accessKey || !secretKey || !bucket) {
        throw new Error("STORAGE_CONFIGURATION_MISSING");
    }

    const parsed = new URL(endpoint);

    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        throw new Error("STORAGE_ENDPOINT_INVALID");
    }

    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
        throw new Error("STORAGE_BUCKET_INVALID");
    }

    return {
        accessKey,
        secretKey,
        bucket,
        host: `${bucket}.${parsed.host}`,
        region: "auto"
    };
}

async function s3Request(env, method, key, body = null, contentType = null) {
    const config = getConfig(env);

    if (
        typeof key !== "string" ||
        !key ||
        key.startsWith("/") ||
        key.includes("..") ||
        key.includes("\\")
    ) {
        throw new Error("STORAGE_KEY_INVALID");
    }

    const now = new Date();
    const amzDate = timestamp(now);
    const date = amzDate.slice(0, 8);
    const uri = "/" + encodePath(key);
    const payloadHash = await sha256(
        body === null ? new Uint8Array() : body
    );

    const headers = {
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate
    };

    if (contentType) {
        headers["content-type"] = contentType;
    }

    const canonicalHeaderValues = {
        host: config.host,
        ...headers
    };

    const signedHeaders = Object.keys(canonicalHeaderValues)
        .sort()
        .join(";");

    const canonicalHeaders = Object.keys(canonicalHeaderValues)
        .sort()
        .map(name => `${name}:${canonicalHeaderValues[name].trim()}\\n`)
        .join("");

    const scope = `${date}/${config.region}/s3/aws4_request`;

    const canonicalRequest = [
        method,
        uri,
        "",
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join("\n");

    const stringToSign = [
        "AWS4-HMAC-SHA256",
        amzDate,
        scope,
        await sha256(encoder.encode(canonicalRequest))
    ].join("\n");

    const keyBytes = await signingKey(
        config.secretKey,
        date,
        config.region,
        "s3"
    );

    const signature = hex(await hmac(keyBytes, stringToSign));

    headers.authorization =
        `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return fetch(`https://${config.host}${uri}`, {
        method,
        headers,
        body: body === null ? undefined : body
    });
}

export async function putObject(env, key, bytes, contentType) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new Error("STORAGE_EMPTY_FILE");
    }

    const response = await s3Request(
        env,
        "PUT",
        key,
        bytes,
        contentType || "application/octet-stream"
    );

    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`STORAGE_UPLOAD_FAILED_${response.status}`);
    }

    return true;
}

export async function getObject(env, key) {
    const response = await s3Request(env, "GET", key);

    if (response.status === 404) {
        await response.body?.cancel();
        return null;
    }

    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`STORAGE_DOWNLOAD_FAILED_${response.status}`);
    }

    return response;
}

export async function deleteObject(env, key) {
    const response = await s3Request(env, "DELETE", key);

    if (!response.ok && response.status !== 404) {
        await response.body?.cancel();
        throw new Error(`STORAGE_DELETE_FAILED_${response.status}`);
    }

    return true;
}
