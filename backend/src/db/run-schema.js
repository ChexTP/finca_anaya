import { readFile } from "fs/promises";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { pool } from "../db.js";
import { ensureUserOperatorColumn } from "../models/userOperators.model.js";
import { reconcileLiquidationAmounts } from "../models/liquidationReconciliation.model.js";
import { addWarehouseNotesColumns } from "./warehouse-notes.js";
import { addPayablePaymentAdjustments } from "./payable-payment-adjustments.js";
import { addSalePriceAdjustments } from "./sale-price-adjustments.js";

const currentDir = dirname(fileURLToPath(import.meta.url));

const runSchema = async () => {
  try {
    const schemaPath = join(currentDir, "schema.sql");
    const schema = await readFile(schemaPath, "utf8");

    await pool.query(schema);
    await addWarehouseNotesColumns(pool);
    await addPayablePaymentAdjustments(pool);
    await addSalePriceAdjustments(pool);
    await ensureUserOperatorColumn();
    const liquidationReport = await reconcileLiquidationAmounts();
    console.log("Conciliacion de liquidaciones:", JSON.stringify(liquidationReport));
    console.log("Esquema de base de datos ejecutado correctamente");
  } catch (error) {
    console.error("Error al ejecutar el esquema:", error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
};

runSchema();
