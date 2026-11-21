import { pool } from "../db.js";
import { getNextCode } from "./codeCounters.model.js";
import { normalizeLiquidationSnapshot } from "../utils/liquidationAmounts.js";

export const findPayableCategoryById = async (id) => {
  const result = await pool.query("SELECT * FROM payable_categories WHERE id = $1 LIMIT 1", [id]);
  return result.rows[0];
};

export const getNextPayableCode = async () => {
  return getNextCode({ prefix: "CXP", tableName: "accounts_payable" });
};

export const listPayables = async ({ status, categoryId, supplierId, lotId }) => {
  const params = [];
  const conditions = [
    "payable_categories.name = 'Lote de cafe'",
    "(accounts_payable.lot_id IS NOT NULL OR accounts_payable.purchase_order_snapshot->>'isGrouped' = 'true')",
  ];

  if (status) {
    params.push(status);
    conditions.push(`accounts_payable.status = $${params.length}`);
  }

  if (categoryId) {
    params.push(categoryId);
    conditions.push(`accounts_payable.category_id = $${params.length}`);
  }

  if (supplierId) {
    params.push(supplierId);
    conditions.push(`accounts_payable.supplier_id = $${params.length}`);
  }

  if (lotId) {
    params.push(lotId);
    conditions.push(`accounts_payable.lot_id = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const result = await pool.query(
    `
    SELECT
      accounts_payable.*,
      payable_categories.name AS category_name,
      suppliers.name AS supplier_name,
      suppliers.phone AS supplier_phone,
      suppliers.address AS supplier_address,
      suppliers.origin_zone AS supplier_origin_zone,
      coffee_lots.code AS lot_code,
      coffee_lots.presentation AS lot_presentation,
      coffee_lots.gross_weight_kg,
      coffee_lots.net_weight_kg,
      coffee_lots.purchase_price_per_kg,
      coffee_lots.purchase_total,
      coffee_lots.performance_factor,
      coffee_types.name AS coffee_type_name,
      coffee_profiles.name AS coffee_profile_name,
      coffee_lots.commercial_classification,
      coffee_lots.coffee_variety,
      users.name AS created_by_name,
      COALESCE((
        SELECT json_agg(
          json_build_object(
            'id', accounts_payable_payments.id,
            'amount', accounts_payable_payments.amount,
            'payment_method_id', accounts_payable_payments.payment_method_id,
            'payment_method_name', payment_methods.name,
            'payment_reference', accounts_payable_payments.payment_reference,
            'paid_at', accounts_payable_payments.paid_at,
            'notes', accounts_payable_payments.notes
          )
          ORDER BY accounts_payable_payments.paid_at ASC, accounts_payable_payments.id ASC
        )
        FROM accounts_payable_payments
        LEFT JOIN payment_methods ON payment_methods.id = accounts_payable_payments.payment_method_id
        WHERE accounts_payable_payments.payable_id = accounts_payable.id
      ), '[]'::json) AS payments
    FROM accounts_payable
    INNER JOIN payable_categories ON payable_categories.id = accounts_payable.category_id
    LEFT JOIN suppliers ON suppliers.id = accounts_payable.supplier_id
    LEFT JOIN coffee_lots ON coffee_lots.id = accounts_payable.lot_id
    LEFT JOIN coffee_types ON coffee_types.id = coffee_lots.coffee_type_id
    LEFT JOIN coffee_profiles ON coffee_profiles.id = coffee_lots.coffee_profile_id
    LEFT JOIN users ON users.id = accounts_payable.created_by
    ${where}
    ORDER BY accounts_payable.created_at DESC
    `,
    params
  );

  return result.rows;
};

export const findPayableById = async (id) => {
  const payableResult = await pool.query(
    `
    SELECT
      accounts_payable.*,
      payable_categories.name AS category_name,
      suppliers.name AS supplier_name,
      suppliers.phone AS supplier_phone,
      suppliers.address AS supplier_address,
      suppliers.origin_zone AS supplier_origin_zone,
      coffee_lots.code AS lot_code,
      coffee_lots.presentation AS lot_presentation,
      coffee_lots.gross_weight_kg,
      coffee_lots.net_weight_kg,
      coffee_lots.purchase_price_per_kg,
      coffee_lots.purchase_total,
      coffee_lots.performance_factor,
      coffee_types.name AS coffee_type_name,
      coffee_profiles.name AS coffee_profile_name,
      coffee_lots.commercial_classification,
      coffee_lots.coffee_variety,
      users.name AS created_by_name
    FROM accounts_payable
    INNER JOIN payable_categories ON payable_categories.id = accounts_payable.category_id
    LEFT JOIN suppliers ON suppliers.id = accounts_payable.supplier_id
    LEFT JOIN coffee_lots ON coffee_lots.id = accounts_payable.lot_id
    LEFT JOIN coffee_types ON coffee_types.id = coffee_lots.coffee_type_id
    LEFT JOIN coffee_profiles ON coffee_profiles.id = coffee_lots.coffee_profile_id
    LEFT JOIN users ON users.id = accounts_payable.created_by
    WHERE accounts_payable.id = $1
      AND payable_categories.name = 'Lote de cafe'
      AND (accounts_payable.lot_id IS NOT NULL OR accounts_payable.purchase_order_snapshot->>'isGrouped' = 'true')
    LIMIT 1
    `,
    [id]
  );
  const payable = payableResult.rows[0];

  if (!payable) {
    return null;
  }

  const paymentsResult = await pool.query(
    `
    SELECT
      accounts_payable_payments.*,
      payment_methods.name AS payment_method_name,
      users.name AS registered_by_name,
      COALESCE((
        SELECT json_agg(json_build_object(
          'previous_amount', adjustment.previous_amount,
          'corrected_amount', adjustment.corrected_amount,
          'reason', adjustment.reason,
          'edited_by_name', editor.name,
          'edited_at', adjustment.edited_at
        ) ORDER BY adjustment.edited_at, adjustment.id)
        FROM payable_payment_adjustments adjustment
        LEFT JOIN users editor ON editor.id = adjustment.edited_by
        WHERE adjustment.payment_id = accounts_payable_payments.id
          AND adjustment.payable_id = accounts_payable_payments.payable_id
      ), '[]'::json) AS adjustments
    FROM accounts_payable_payments
    LEFT JOIN payment_methods ON payment_methods.id = accounts_payable_payments.payment_method_id
    LEFT JOIN users ON users.id = accounts_payable_payments.registered_by
    WHERE accounts_payable_payments.payable_id = $1
    ORDER BY accounts_payable_payments.paid_at ASC, accounts_payable_payments.id ASC
    `,
    [id]
  );

  return {
    ...payable,
    payments: paymentsResult.rows,
  };
};

export const updatePurchaseOrderDocument = async ({ id, code, purchaseOrderSnapshot, total, notes }) => {
  if (purchaseOrderSnapshot) {
    const items = Array.isArray(purchaseOrderSnapshot.items) && purchaseOrderSnapshot.items.length
      ? purchaseOrderSnapshot.items : [purchaseOrderSnapshot];
    purchaseOrderSnapshot = normalizeLiquidationSnapshot(purchaseOrderSnapshot, items);
    total = purchaseOrderSnapshot.purchaseTotal;
  }
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `
      UPDATE accounts_payable
      SET
        code = COALESCE($2, code),
        purchase_order_snapshot = COALESCE($3::jsonb, purchase_order_snapshot),
        total = COALESCE($4, total),
        balance_due = GREATEST(COALESCE($4, total) - amount_paid, 0),
        status = CASE
          WHEN amount_paid >= COALESCE($4, total) THEN 'pagada'
          WHEN amount_paid > 0 THEN 'pago_parcial'
          ELSE 'pendiente'
        END,
        notes = COALESCE($5, notes),
        updated_at = NOW()
      WHERE id = $1
      RETURNING *
      `,
      [
        id,
        code || null,
        purchaseOrderSnapshot ? JSON.stringify(purchaseOrderSnapshot) : null,
        total ?? null,
        notes ?? null,
      ]
    );
    const payable = result.rows[0];

    if (!payable) {
      await client.query("ROLLBACK");
      return null;
    }

    const snapshotItems = Array.isArray(purchaseOrderSnapshot?.items)
      ? purchaseOrderSnapshot.items
      : [];

    for (const item of snapshotItems) {
      const lotId = Number(item.id);
      const purchasePricePerKg = Number(item.purchasePricePerKg);
      const purchaseTotal = Number(item.purchaseTotal);

      if (
        Number.isInteger(lotId) &&
        Number.isFinite(purchasePricePerKg) &&
        Number.isFinite(purchaseTotal)
      ) {
        await client.query(
          `
          UPDATE coffee_lots
          SET
            purchase_price_per_kg = $1,
            purchase_total = $2,
            updated_at = NOW()
          WHERE id = $3
          `,
          [purchasePricePerKg, purchaseTotal, lotId]
        );
      }
    }

    await client.query("COMMIT");
    return payable;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const createPayable = async ({
  code,
  categoryId,
  supplierId,
  lotId,
  status,
  thirdPartyName,
  description,
  total,
  amountPaid,
  dueDate,
  paymentMethodId,
  paymentReference,
  paidAt,
  notes,
  createdBy,
}) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const balanceDue = Number((total - amountPaid).toFixed(2));

    const payableResult = await client.query(
      `
      INSERT INTO accounts_payable (
        code,
        category_id,
        supplier_id,
        lot_id,
        status,
        third_party_name,
        description,
        total,
        amount_paid,
        balance_due,
        due_date,
        notes,
        created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
      `,
      [
        code,
        categoryId,
        supplierId || null,
        lotId || null,
        status,
        thirdPartyName || null,
        description,
        total,
        amountPaid,
        balanceDue,
        dueDate || null,
        notes || null,
        createdBy,
      ]
    );
    const payable = payableResult.rows[0];

    if (amountPaid > 0) {
      await client.query(
        `
        INSERT INTO accounts_payable_payments (
          payable_id,
          amount,
          payment_method_id,
          payment_reference,
          paid_at,
          notes,
          registered_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        `,
        [
          payable.id,
          amountPaid,
          paymentMethodId,
          paymentReference,
          paidAt || new Date(),
          "Pago inicial registrado al crear la cuenta por pagar",
          createdBy,
        ]
      );
    }

    await client.query("COMMIT");
    return payable;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const correctPayablePayment = async ({ payableId, paymentId, amount, reason, editedBy, expectedAmount }) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const account = await client.query("SELECT * FROM accounts_payable WHERE id = $1 FOR UPDATE", [payableId]);
    const payable = account.rows[0];
    if (!payable) {
      await client.query("ROLLBACK");
      return null;
    }
    const result = await client.query(
      "SELECT * FROM accounts_payable_payments WHERE id = $1 AND payable_id = $2 FOR UPDATE", [paymentId, payableId]
    );
    const payment = result.rows[0];
    if (!payment) {
      await client.query("ROLLBACK");
      return { paymentNotFound: true };
    }
    const cents = (value) => Math.round(Number(value) * 100);
    const previous = cents(payment.amount);
    if (previous !== cents(expectedAmount)) {
      await client.query("ROLLBACK");
      return { stalePayment: true };
    }
    const corrected = cents(amount);
    const paid = cents(payable.amount_paid);
    const total = cents(payable.total);
    // Keep any legacy payments not itemized in the ledger; change only this payment's difference.
    const nextPaid = paid - previous + corrected;
    if (paid < previous || nextPaid < 0 || nextPaid > total) {
      await client.query("ROLLBACK");
      return { invalidBalance: true };
    }
    if (previous !== corrected) {
      await client.query("UPDATE accounts_payable_payments SET amount = $1 WHERE id = $2 AND payable_id = $3", [amount, paymentId, payableId]);
      await client.query(`INSERT INTO payable_payment_adjustments
        (payable_id, payment_id, previous_amount, corrected_amount, reason, edited_by)
        VALUES ($1, $2, $3, $4, $5, $6)`, [payableId, paymentId, payment.amount, amount, reason, editedBy]);
      await client.query(`UPDATE accounts_payable
        SET amount_paid = $1, balance_due = $2, status = $3,
          due_date = CASE WHEN $2::numeric = 0 THEN NULL ELSE due_date END, updated_at = NOW()
        WHERE id = $4`, [nextPaid / 100, (total - nextPaid) / 100, nextPaid === total ? "pagada" : nextPaid > 0 ? "pago_parcial" : "pendiente", payableId]);
    }
    await client.query("COMMIT");
    return { corrected: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export const registerPayablePayment = async ({
  payableId,
  amount,
  paymentMethodId,
  paymentReference,
  paidAt,
  notes,
  registeredBy,
}) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const payableResult = await client.query(
      `
      SELECT *
      FROM accounts_payable
      WHERE id = $1
      FOR UPDATE
      `,
      [payableId]
    );
    const payable = payableResult.rows[0];

    if (!payable) {
      await client.query("ROLLBACK");
      return null;
    }

    const currentBalance = Number(payable.balance_due);

    if (amount > currentBalance) {
      await client.query("ROLLBACK");
      return { amountTooHigh: true, payable };
    }

    await client.query(
      `
      INSERT INTO accounts_payable_payments (
        payable_id,
        amount,
        payment_method_id,
        payment_reference,
        paid_at,
        notes,
        registered_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [payableId, amount, paymentMethodId, paymentReference, paidAt, notes || null, registeredBy]
    );

    const newAmountPaid = Number((Number(payable.amount_paid) + amount).toFixed(2));
    const newBalance = Number((Number(payable.total) - newAmountPaid).toFixed(2));
    const newStatus = newBalance === 0 ? "pagada" : "pago_parcial";

    const updateResult = await client.query(
      `
      UPDATE accounts_payable
      SET
        amount_paid = $1,
        balance_due = $2,
        status = $3,
        due_date = CASE WHEN $2::numeric = 0 THEN NULL ELSE due_date END,
        updated_at = NOW()
      WHERE id = $4
      RETURNING *
      `,
      [newAmountPaid, newBalance, newStatus, payableId]
    );

    await client.query("COMMIT");
    return updateResult.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};
