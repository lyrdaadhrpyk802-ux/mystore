-- ============================================
-- 0003_admin_auth.sql - Admin Authentication
-- ============================================

CREATE TABLE admin_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TEXT,

    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX idx_admin_sessions_user
ON admin_sessions(user_id);

CREATE INDEX idx_admin_sessions_expiry
ON admin_sessions(expires_at);

CREATE TABLE admin_login_limits (
    key_hash TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL DEFAULT 0
        CHECK (attempts >= 0),
    window_started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    locked_until TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_admin_login_limits_lock
ON admin_login_limits(locked_until);
