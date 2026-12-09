import test from "node:test";
import assert from "node:assert/strict";
import { withoutIssuerIdentity } from "../src/utils/documentIssuer.js";
import { pool } from "../src/db.js";
import { exportBackupModule } from "../src/models/backups.model.js";
import { buildQuoteDocument } from "../src/models/documents.model.js";

const terms = { company: "Asociacion Huila Coffee Farmers", taxId: "901847571", beneficiaryTaxId: "901.729.179", bankDetails: "Cuenta bancaria", bankCountry: "Colombia", bankName: "Banco", swiftCode: "SWIFT", accountNumber: "123456789", beneficiaryName: "Beneficiario", packaging: "Al vacio", advance: "30%" };

test("omite identificacion del emisor sin alterar otros terminos ni el original", () => {
  assert.deepEqual(withoutIssuerIdentity(terms), { packaging: "Al vacio", advance: "30%" });
  assert.equal(terms.taxId, "901847571");
  assert.deepEqual(withoutIssuerIdentity(null), {});
});

test("exportaciones CSV/PDF y documentos antiguos no exponen la identidad retirada", async () => {
  const original = pool.query;
  const row = { id: 1, code: "COT-TEST", quote_type: "lista_precios", quote_terms: terms, client_name: "Cliente", client_document_type: "NIT", client_document_number: "900555777", currency: "COP", shipping_cost: 0, notes: "Nota cliente" };
  const queries = [];
  pool.query = async (sql) => {
    queries.push(sql);
    if (sql.includes("FROM quote_items")) return { rows: [] };
    return { rows: [row] };
  };
  try {
    for (const format of ["csv", "pdf"]) {
      const exported = await exportBackupModule({ moduleName: "quotes", exportedBy: 1, format });
      assert.equal(exported[0].quote_terms.taxId, undefined);
      assert.equal(exported[0].quote_terms.company, undefined);
      assert.equal(exported[0].quote_terms.bankDetails, undefined);
      assert.equal(exported[0].quote_terms.accountNumber, undefined);
      assert.equal(exported[0].quote_terms.packaging, "Al vacio");
    }
    const document = await buildQuoteDocument(1);
    assert.equal(document.terms.company, undefined);
    assert.equal(document.terms.taxId, undefined);
    assert.equal(document.terms.bankDetails, undefined);
    assert.equal(document.terms.accountNumber, undefined);
    assert.equal(document.client.documentNumber, "900555777");
    assert.equal(document.notes, "Nota cliente");
    assert.equal(row.quote_terms, terms);
    assert.equal((await exportBackupModule({ moduleName: "clients", exportedBy: 1 }))[0], row);
    assert.equal((await exportBackupModule({ moduleName: "suppliers", exportedBy: 1 }))[0], row);
    assert.ok(!queries.some((sql) => /UPDATE |DELETE |ALTER TABLE/.test(sql)));
  } finally { pool.query = original; }
});
