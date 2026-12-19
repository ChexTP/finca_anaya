export const addSalePriceAdjustments = async (db) => {
  await db.query(`
    CREATE TABLE IF NOT EXISTS sale_price_adjustments (
      id SERIAL PRIMARY KEY,
      sale_id INTEGER NOT NULL,
      previous_values JSONB NOT NULL,
      corrected_values JSONB NOT NULL,
      reason TEXT NOT NULL,
      edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      edited_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_sale_price_adjustments_sale
      ON sale_price_adjustments(sale_id, edited_at);
  `);
};
