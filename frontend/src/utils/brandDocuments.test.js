import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { companyBrand } from "./brand.js";

test("marca imprimible sin razon social ni NIT retirados en todas las plantillas", async () => {
  assert.equal(companyBrand.name, "Anaya Coffee");
  assert.equal(companyBrand.legalName, undefined);
  assert.equal(companyBrand.nit, undefined);
  assert.equal(companyBrand.bankDetails, undefined);
  for (const path of [
    "./commercialDocuments.js", "./purchaseOrderDocument.js",
    "../modules/samples/SamplesPage.jsx", "../modules/warehouse/WarehousePage.jsx",
    "../modules/warehouse/LotReservationsPage.jsx", "../modules/backups/BackupsPage.jsx",
    "../modules/commercial/CommercialPage.jsx",
  ]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.ok(!/Huila\s+Coffee\s+Farmers|901[.\s-]*847[.\s-]*571|companyBrand\.(?:legalName|nit)/i.test(source), path);
    assert.ok(!/453[-\s]*0000[-\s]*6876|453[-\s]*000054[-\s]*46|getBankRows/.test(source), path);
  }
  const purchase = await readFile(new URL("./purchaseOrderDocument.js", import.meta.url), "utf8");
  assert.ok(purchase.includes('"NIT o C.C."'));
  assert.ok(purchase.includes('"supplierDocument"'));
  assert.ok(purchase.includes("Iv\u00e1n Andr\u00e9s Salinas Leit\u00f3n"));
  assert.ok(!/ELIANA\s+SOFIA\s+CLAROS\s+MEDINA/i.test(purchase));
});
