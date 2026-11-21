import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "../src/config.js";
import { pool } from "../src/db.js";
import router from "../src/routes/payables.routes.js";
import { correctPayablePayment } from "../src/models/payables.model.js";
import { addPayablePaymentAdjustments } from "../src/db/payable-payment-adjustments.js";

const withLedger = async (fn, { total = 32276400, paid = 28897716, previous = 18897716, missing = false, failAudit = false } = {}) => {
  const original = pool.connect;
  const calls = [];
  pool.connect = async () => ({
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("SELECT * FROM accounts_payable WHERE")) return { rows: [{ id: 81, total, amount_paid: paid }] };
      if (sql.includes("SELECT * FROM accounts_payable_payments")) {
        assert.deepEqual(params.map(Number), [7, 81]);
        assert.ok(sql.includes("AND payable_id = $2 FOR UPDATE"));
        return { rows: missing ? [] : [{ id: 7, payable_id: 81, amount: previous, registered_by: 9 }] };
      }
      if (failAudit && sql.includes("INSERT INTO payable_payment_adjustments")) throw new Error("audit failure");
      return { rows: [] };
    }, release() {},
  });
  try { await fn(calls); } finally { pool.connect = original; }
};
const correction = (extra = {}) => ({ payableId: 81, paymentId: 7, amount: 8000000, expectedAmount: 18897716, reason: "Abono registrado por mayor valor", editedBy: 1, ...extra });

test("corregir un abono conserva los demas pagos, calcula saldo y deja auditoria atomica", async () => {
  await withLedger(async calls => {
    assert.equal((await correctPayablePayment(correction())).corrected, true);
    const update = calls.find(c => c.sql.includes("UPDATE accounts_payable\n"));
    assert.deepEqual(update.params, [18000000, 14276400, "pago_parcial", 81]);
    const payment = calls.find(c => c.sql.includes("UPDATE accounts_payable_payments"));
    assert.deepEqual(payment.params, [8000000, 7, 81]);
    assert.ok(!/registered_by|payment_method_id|paid_at|payment_reference/.test(payment.sql));
    assert.deepEqual(calls.find(c => c.sql.includes("INSERT INTO payable_payment_adjustments")).params, [81, 7, 18897716, 8000000, "Abono registrado por mayor valor", 1]);
    assert.equal(calls.at(-1).sql, "COMMIT");
    assert.ok(!calls.some(c => /inventory|coffee_lots|purchase_order_snapshot/.test(c.sql)));
  });
});

test("una compra pagada vuelve a parcial; conserva pagos heredados no individualizados", async () => {
  await withLedger(async calls => {
    await correctPayablePayment(correction({ amount: 20, expectedAmount: 70 }));
    assert.deepEqual(calls.find(c => c.sql.includes("UPDATE accounts_payable\n")).params, [50, 50, "pago_parcial", 81]);
  }, { total: 100, paid: 100, previous: 70 });
  await withLedger(async calls => {
    await correctPayablePayment(correction({ amount: 5, expectedAmount: 10 }));
    assert.deepEqual(calls.find(c => c.sql.includes("UPDATE accounts_payable\n")).params, [85, 15, "pago_parcial", 81]);
  }, { total: 100, paid: 90, previous: 10 });
});

test("bloquea exceso, saldo inconsistente, pago ajeno y edicion obsoleta sin escribir", async () => {
  for (const [settings, input, flag] of [
    [{}, { amount: 23000000 }, "invalidBalance"],
    [{ paid: 100 }, {}, "invalidBalance"],
    [{ missing: true }, {}, "paymentNotFound"],
    [{}, { expectedAmount: 20000000 }, "stalePayment"],
  ]) await withLedger(async calls => {
    assert.equal((await correctPayablePayment(correction(input)))[flag], true);
    assert.equal(calls.at(-1).sql, "ROLLBACK");
    assert.ok(!calls.some(c => /UPDATE|INSERT/.test(c.sql.replace(/FOR UPDATE/g, ""))));
  }, settings);
});

test("fallar auditoria revierte la transaccion completa", async () => {
  await withLedger(async calls => {
    await assert.rejects(correctPayablePayment(correction()), /audit failure/);
    assert.equal(calls.at(-1).sql, "ROLLBACK");
    assert.ok(!calls.some(c => c.sql === "COMMIT"));
  }, { failAudit: true });
});

test("ruta real: solo administrador puede corregir y valida importe/motivo antes de acceder a DB", async () => {
  const app = express(); app.use(express.json()); app.use("/payables", router);
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const original = pool.connect;
  const originalQuery = pool.query;
  let accessed = false;
  pool.connect = async () => { accessed = true; throw new Error("unexpected DB access"); };
  const call = async (role, body) => {
    const headers = { "Content-Type": "application/json" };
    if (role) headers.Authorization = `Bearer ${jwt.sign({ id: 1, role }, JWT_SECRET)}`;
    return fetch(`http://127.0.0.1:${server.address().port}/payables/81/payments/7`, { method: "PUT", headers, body: JSON.stringify(body) });
  };
  try {
    const valid = { amount: 8000000, expectedAmount: 18897716, reason: "Correccion" };
    assert.equal((await call(null, valid)).status, 401);
    for (const role of ["accounting", "inventory_viewer", "warehouse", "samples", "seller", "laboratory"]) assert.equal((await call(role, { ...valid, role: "admin" })).status, 403, role);
    for (const amount of [0, -1, null, "abc", 1.001, true, [1]]) assert.equal((await call("admin", { ...valid, amount })).status, 400);
    assert.equal((await call("admin", { ...valid, reason: "  " })).status, 400);
    assert.equal((await call("admin", { ...valid, expectedAmount: null })).status, 400);
    assert.equal(accessed, false);
    pool.query = async (sql) => ({ rows: sql.includes("FROM accounts_payable_payments")
      ? [{ id: 7, amount: 8000000, adjustments: [] }]
      : [{ id: 81, total: 32276400, amount_paid: 18000000, balance_due: 14276400, status: "pago_parcial" }] });
    await withLedger(async calls => {
      const response = await call("admin", { ...valid, editedBy: 999 });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.balance_due, 14276400);
      assert.equal(calls.find(c => c.sql.includes("INSERT INTO payable_payment_adjustments")).params[5], 1);
    });
  } finally { pool.connect = original; pool.query = originalQuery; await new Promise(resolve => server.close(resolve)); }
});

test("migracion de auditoria no modifica datos ni esquema existente", async () => {
  let sql;
  await addPayablePaymentAdjustments({ query: async value => { sql = value; } });
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS payable_payment_adjustments"));
  assert.ok(!/UPDATE |DELETE FROM|DROP |ALTER TABLE/.test(sql));
});
