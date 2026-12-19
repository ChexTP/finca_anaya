import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { pool } from "../src/db.js";
import { JWT_SECRET } from "../src/config.js";
import router from "../src/routes/sales.routes.js";
import { correctSalePrices } from "../src/models/salePrices.model.js";
import { addSalePriceAdjustments } from "../src/db/sale-price-adjustments.js";

const updatedAt = "2026-12-18T12:00:00.000Z";
const input = (extra = {}) => ({ saleId: 614, items: [{ id: 41, unitPrice: 100 }, { id: 42, unitPrice: 200 }],
  expectedUpdatedAt: updatedAt, reason: "Precio especial acordado con el cliente", editedBy: 1, ...extra });

const withSale = async (fn, settings = {}) => {
  const original = pool.connect;
  const calls = [];
  const sale = { id: 614, status: "despachada", currency: "COP", subtotal: 900, total: 950,
    shipping_cost: 50, amount_paid: 100, updated_at: updatedAt, ...settings.sale };
  pool.connect = async () => ({
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT * FROM sales")) return { rows: settings.missing ? [] : [sale] };
      if (sql.startsWith("SELECT * FROM sale_items")) return { rows: [
        { id: 41, quantity_kg: 2, unit_price: 200, line_total: 400 },
        { id: 42, quantity_kg: 3, unit_price: 166.67, line_total: 500 },
      ] };
      if (sql.includes("ROUND(item.quantity_kg")) {
        assert.ok(sql.includes("WHERE item.sale_id = $1"));
        assert.ok(sql.includes("q.price_basis"));
        const corrected = JSON.parse(params[1]);
        return { rows: corrected.map((i, index) => ({ id: i.id, unit_price: String(i.unit_price),
          line_total: String(Number((i.unit_price * [2, 3][index] * (settings.pounds ? 2.2046 : 1)).toFixed(2))) })) };
      }
      if (sql.includes("SUM(amount)")) return { rows: [{ amount_paid: settings.paid ?? 100 }] };
      if (sql.includes("UPDATE sales SET")) return { rows: [{ ...sale, subtotal: params[1], total: params[2],
        amount_paid: params[3], balance_due: params[4], payment_status: params[5] }] };
      if (settings.failAudit && sql.includes("INSERT INTO sale_price_adjustments")) throw new Error("audit failure");
      return { rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); },
  });
  try { await fn(calls); } finally { pool.connect = original; }
};

test("corrige solo importes de una venta, conserva abonos/envio y registra auditoria atomica", async () => {
  await withSale(async calls => {
    const result = await correctSalePrices(input());
    assert.equal(result.sale.total, 850);
    assert.equal(result.sale.balance_due, 750);
    assert.equal(result.sale.payment_status, "pago_parcial");
    assert.deepEqual(calls.find(c => c.sql.includes("UPDATE sales SET")).params, [614, 800, 850, 100, 750, "pago_parcial"]);
    const items = calls.find(c => c.sql.includes("UPDATE sale_items"));
    assert.equal(items.params[0], 614);
    assert.ok(!/quantity_kg\s*=|lot_id\s*=/.test(items.sql));
    const saleUpdate = calls.find(c => c.sql.includes("UPDATE sales SET"));
    assert.ok(!/status\s*=|shipping_cost\s*=/.test(saleUpdate.sql.replace("payment_status", "paymentState")));
    const audit = calls.find(c => c.sql.includes("INSERT INTO sale_price_adjustments"));
    assert.equal(audit.params[0], 614);
    assert.equal(audit.params[4], 1);
    assert.equal(JSON.parse(audit.params[1]).total, 950);
    assert.equal(JSON.parse(audit.params[2]).total, 850);
    assert.ok(!calls.some(c => /UPDATE (?:quotes|quote_items|coffee_profiles|coffee_lots)|DELETE FROM|INSERT INTO sale_payments/.test(c.sql)));
    assert.equal(calls.at(-2).sql, "COMMIT");
  });
});

test("recalcula pagos totales, pendientes y conserva pagos heredados", async () => {
  for (const [paid, status, balance] of [[850, "pagada", 0], [0, "pendiente_pago", 850]]) {
    await withSale(async () => {
      const { sale } = await correctSalePrices(input());
      assert.equal(sale.payment_status, status);
      assert.equal(sale.balance_due, balance);
    }, { paid, sale: { amount_paid: paid } });
  }
  await withSale(async () => {
    assert.equal((await correctSalePrices(input())).sale.amount_paid, 200);
  }, { paid: 100, sale: { amount_paid: 200 } });
});

test("precios en USD/lb mantienen la conversion y el envio de la venta", async () => {
  await withSale(async calls => {
    const { sale } = await correctSalePrices(input());
    assert.equal(sale.subtotal, 1763.68);
    assert.equal(sale.total, 1813.68);
    assert.ok(calls.find(c => c.sql.includes("ROUND(item.quantity_kg")).sql.includes("THEN 2.2046 ELSE 1"));
  }, { pounds: true, sale: { currency: "USD" } });
});

test("bloquea venta inexistente, no despachada, datos obsoletos, items ajenos y total menor a pagos sin escribir", async () => {
  for (const [settings, extra, error] of [
    [{ missing: true }, {}, "notFound"],
    [{ sale: { status: "alistada" } }, {}, "invalidStatus"],
    [{}, { expectedUpdatedAt: "2026-12-17T12:00:00Z" }, "staleSale"],
    [{}, { items: [{ id: 999, unitPrice: 100 }] }, "invalidItems"],
    [{}, { items: [{ id: 41, unitPrice: 1 }, { id: 41, unitPrice: 2 }] }, "invalidItems"],
    [{ paid: 900 }, {}, "belowPaid"],
  ]) await withSale(async calls => {
    assert.equal((await correctSalePrices(input(extra))).error, error);
    assert.ok(!calls.some(c => /UPDATE sale_items|UPDATE sales SET|INSERT INTO/.test(c.sql)));
    assert.equal(calls.at(-2).sql, "ROLLBACK");
  }, settings);
});

test("si falla la auditoria se revierte tambien la correccion", async () => {
  await withSale(async calls => {
    await assert.rejects(correctSalePrices(input()), /audit failure/);
    assert.equal(calls.at(-2).sql, "ROLLBACK");
    assert.ok(!calls.some(c => c.sql === "COMMIT"));
  }, { failAudit: true });
});

test("ruta real exclusiva de admin: rechaza otros roles, valores invalidos y actor falsificado", async () => {
  const app = express(); app.use(express.json()); app.use("/sales", router);
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const call = (role, body) => fetch(`http://127.0.0.1:${server.address().port}/sales/614/prices`, {
    method: "PUT", headers: { "Content-Type": "application/json", ...(role ? { Authorization: `Bearer ${jwt.sign({ id: 1, role }, JWT_SECRET)}` } : {}) },
    body: JSON.stringify(body),
  });
  const original = pool.connect;
  let accessed = false;
  pool.connect = async () => { accessed = true; throw new Error("unexpected DB access"); };
  try {
    assert.equal((await call(null, input())).status, 401);
    for (const role of ["accounting", "inventory_viewer", "warehouse", "samples", "seller", "laboratory"]) {
      assert.equal((await call(role, { ...input(), role: "admin" })).status, 403);
    }
    for (const price of [-1, null, "abc", "100", 1.001, true, 1e12]) {
      assert.equal((await call("admin", { ...input(), items: [{ id: 41, unitPrice: price }] })).status, 400);
    }
    for (const extra of [{ reason: "  " }, { expectedUpdatedAt: null }, { items: [] }, { items: [null] }]) {
      assert.equal((await call("admin", input(extra))).status, 400);
    }
    assert.equal(accessed, false);
    await withSale(async calls => {
      const response = await call("admin", input({ editedBy: 999 }));
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.balance_due, 750);
      assert.equal(calls.find(c => c.sql.includes("INSERT INTO sale_price_adjustments")).params[4], 1);
    });
  } finally { pool.connect = original; await new Promise(resolve => server.close(resolve)); }
});

test("migracion solo agrega auditoria, sin modificar registros existentes", async () => {
  let sql;
  await addSalePriceAdjustments({ query: async value => { sql = value; } });
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS sale_price_adjustments"));
  assert.ok(!/UPDATE |DELETE FROM|DROP |ALTER TABLE/.test(sql));
});
