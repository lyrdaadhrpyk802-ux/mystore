-- ============================================
-- 0006_unique_payment_per_order.sql
-- Ensure one payment per order
-- ============================================

CREATE UNIQUE INDEX idx_payments_order_unique
ON payments(order_id);
