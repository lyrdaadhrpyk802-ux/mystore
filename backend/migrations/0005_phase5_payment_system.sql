-- ============================================
-- 0005_phase5_payment_system.sql
-- Phase 5 - Manual Payment System
-- ============================================

-- Order expiration
ALTER TABLE orders ADD COLUMN expires_at TEXT;
ALTER TABLE orders ADD COLUMN cancelled_at TEXT;


-- Backfill expiration for existing unpaid orders
UPDATE orders
SET expires_at = datetime(created_at, '+24 hours')
WHERE status = 'pending_payment'
  AND expires_at IS NULL;

-- Payment amount and private receipt metadata
ALTER TABLE payments ADD COLUMN amount INTEGER
    CHECK (amount IS NULL OR amount >= 0);

ALTER TABLE payments ADD COLUMN receipt_key TEXT;
ALTER TABLE payments ADD COLUMN receipt_file_name TEXT;
ALTER TABLE payments ADD COLUMN receipt_content_type TEXT;
ALTER TABLE payments ADD COLUMN receipt_file_size INTEGER
    CHECK (
        receipt_file_size IS NULL
        OR receipt_file_size BETWEEN 1 AND 5242880
    );

-- Singleton payment settings
CREATE TABLE payment_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    card_number TEXT NOT NULL,
    card_holder TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1
        CHECK (enabled IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Query indexes
CREATE INDEX idx_orders_expiration
ON orders(status, expires_at);

CREATE INDEX idx_payments_receipt
ON payments(order_id, status);
