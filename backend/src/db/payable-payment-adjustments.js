export const addPayablePaymentAdjustments = async (db) => {
  await db.query(`
    CREATE TABLE IF NOT EXISTS payable_payment_adjustments (
      id SERIAL PRIMARY KEY,
      payable_id INTEGER NOT NULL,
      payment_id INTEGER NOT NULL,
      previous_amount NUMERIC(14,2) NOT NULL,
      corrected_amount NUMERIC(14,2) NOT NULL,
      reason TEXT NOT NULL,
      edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      edited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_payable_payment_adjustments_payment
      ON payable_payment_adjustments(payment_id, edited_at);
  `);
};
