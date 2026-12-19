import { pool } from "../db.js";

export const correctSalePrices = async ({ saleId, items, expectedUpdatedAt, reason, editedBy }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [sale] } = await client.query("SELECT * FROM sales WHERE id = $1 FOR UPDATE", [saleId]);
    const reject = async (error) => {
      await client.query("ROLLBACK");
      return { error };
    };
    if (!sale) return await reject("notFound");
    if (sale.status !== "despachada") return await reject("invalidStatus");
    if (new Date(sale.updated_at).getTime() !== new Date(expectedUpdatedAt).getTime()) {
      return await reject("staleSale");
    }
    const { rows: previousItems } = await client.query(
      "SELECT * FROM sale_items WHERE sale_id = $1 ORDER BY id FOR UPDATE", [saleId]
    );
    const ids = new Set(items.map(item => item.id));
    if (!previousItems.length || ids.size !== items.length || previousItems.length !== items.length
      || previousItems.some(item => !ids.has(item.id))) return await reject("invalidItems");

    // Calculate with PostgreSQL numeric arithmetic before changing any amounts.
    const { rows: correctedItems } = await client.query(`
      SELECT item.id, correction.unit_price,
        ROUND(item.quantity_kg * correction.unit_price *
          CASE WHEN $3::text = 'USD' AND LOWER(COALESCE(q.price_basis, q.pricing_snapshot->>'priceBasis', 'kg')) = 'lb'
            THEN 2.2046 ELSE 1 END, 2) AS line_total
      FROM sale_items item
      JOIN jsonb_to_recordset($2::jsonb) AS correction(id integer, unit_price numeric) ON correction.id = item.id
      LEFT JOIN quote_items q ON q.id = item.quote_item_id
      WHERE item.sale_id = $1 ORDER BY item.id
    `, [saleId, JSON.stringify(items.map(item => ({ id: item.id, unit_price: item.unitPrice }))), sale.currency]);
    const { rows: [paid] } = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS amount_paid FROM sale_payments WHERE sale_id = $1", [saleId]
    );
    const subtotalCents = correctedItems.reduce((sum, item) => sum + Math.round(Number(item.line_total) * 100), 0);
    const totalCents = subtotalCents + Math.round(Number(sale.shipping_cost || 0) * 100);
    // Preserve recorded legacy payments as well as individually registered payments.
    const amountPaid = Math.max(Number(paid.amount_paid), Number(sale.amount_paid || 0));
    if (!Number.isSafeInteger(totalCents) || totalCents >= 1e14) return await reject("invalidTotal");
    if (totalCents < Math.round(amountPaid * 100)) return await reject("belowPaid");
    const subtotal = subtotalCents / 100;
    const total = totalCents / 100;
    const balance = (totalCents - Math.round(amountPaid * 100)) / 100;
    const paymentStatus = balance <= 0.01 ? "pagada" : amountPaid > 0.01 ? "pago_parcial" : "pendiente_pago";
    await client.query(`
      UPDATE sale_items AS item SET unit_price = correction.unit_price, line_total = correction.line_total
      FROM jsonb_to_recordset($2::jsonb) AS correction(id integer, unit_price numeric, line_total numeric)
      WHERE item.sale_id = $1 AND item.id = correction.id
    `, [saleId, JSON.stringify(correctedItems)]);
    const { rows: [updated] } = await client.query(`
      UPDATE sales SET subtotal = $2, total = $3, amount_paid = $4, balance_due = $5,
        payment_status = $6, updated_at = NOW()
      WHERE id = $1 RETURNING *
    `, [saleId, subtotal, total, amountPaid, balance <= 0.01 ? 0 : balance, paymentStatus]);
    await client.query(`
      INSERT INTO sale_price_adjustments (sale_id, previous_values, corrected_values, reason, edited_by)
      VALUES ($1, $2::jsonb, $3::jsonb, $4, $5)
    `, [saleId,
      JSON.stringify({ subtotal: sale.subtotal, total: sale.total, items: previousItems.map(({ id, unit_price, line_total }) => ({ id, unit_price, line_total })) }),
      JSON.stringify({ subtotal, total, items: correctedItems }), reason, editedBy]);
    await client.query("COMMIT");
    return { sale: { ...updated, items: correctedItems } };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};
