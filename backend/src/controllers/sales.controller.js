import {
  getNextSaleCode,
  listSales,
  findSaleById,
  updateSaleCode,
  convertQuoteToSale,
  createDirectSale,
  updateSaleOperationalStatus,
  cancelSale,
  deleteSaleById,
  registerSalePayment,
  updateSalePayment,
  deleteSalePayment,
  replaceSaleBlendOrder,
  markSaleReadyForBlend,
  markSaleWithoutBlend,
  returnSaleToWarehouseForAssignments,
  updateSaleWarehousePriority,
  updateSaleOrderAssignee,
  updateSaleItemShortage,
  replaceSaleLotAssignments,
  removeSaleLotAssignment,
  getOperationalLotReservations,
  markSalePendingLaboratory,
  updateSaleItemReviews,
  updateSaleAdminStatusOverride,
} from "../models/sales.model.js";
import { logControllerError } from "../utils/logger.js";
import { findQuoteById } from "../models/quotes.model.js";
import { findClientById } from "../models/clients.model.js";
import { findUserById } from "../models/users.model.js";
import {
  findCoffeeProfileById,
  findCoffeeTypeById,
  findLotById,
  findPaymentMethodById,
} from "../models/lots.model.js";
import { calculateOperationalKg } from "../utils/coffeeCalculations.js";
import { correctSalePrices } from "../models/salePrices.model.js";

export const putSalePrices = async (req, res) => {
  const { items, expectedUpdatedAt, reason } = req.body || {};
  const validPrice = (value) => typeof value === "number" && Number.isFinite(value)
    && value >= 0 && value < 1e12 && Number(value.toFixed(2)) === value;
  if (!Number.isSafeInteger(Number(req.params.id)) || Number(req.params.id) <= 0
    || !Array.isArray(items) || !items.length || items.length > 500
    || items.some(item => !item || !Number.isSafeInteger(item.id) || item.id <= 0 || !validPrice(item.unitPrice))
    || new Set(items.map(item => item.id)).size !== items.length
    || typeof expectedUpdatedAt !== "string" || !Number.isFinite(Date.parse(expectedUpdatedAt))
    || typeof reason !== "string" || !reason.trim() || reason.length > 2000) {
    return res.status(400).json({ message: "Revise los precios (maximo dos decimales), los items y el motivo de correccion." });
  }
  try {
    const result = await correctSalePrices({ saleId: Number(req.params.id), items, expectedUpdatedAt,
      reason: reason.trim(), editedBy: req.user.id });
    const errors = {
      notFound: [404, "Venta no encontrada"],
      invalidStatus: [409, "Solo se pueden corregir precios de ventas despachadas."],
      staleSale: [409, "La venta cambio mientras la editaba. Cierre y abra nuevamente la ventana."],
      invalidItems: [400, "Los items no corresponden a la venta completa."],
      invalidTotal: [400, "El total supera el valor permitido."],
      belowPaid: [409, "El nuevo total no puede ser menor que los pagos ya registrados. Revise primero los abonos."],
    };
    if (result.error) {
      const [status, message] = errors[result.error];
      return res.status(status).json({ message });
    }
    res.json({ message: "Precios de venta y saldo actualizados", data: result.sale });
  } catch (error) {
    logControllerError(req, error, { operation: "correctSalePrices" });
    res.status(500).json({ message: "Error al corregir los precios de la venta", error: error.message });
  }
};

const toNumber = (value) => {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  return Number(value);
};

const toText = (value) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
};

const maxDispatchReceiptSize = 4 * 1024 * 1024;

const parseDispatchReceipt = (body) => {
  const receipt = body.dispatchReceipt || {};
  const image = receipt.image || body.receiptImage;
  const fileName = receipt.fileName || body.receiptFileName || null;
  const mimeType = receipt.mimeType || body.receiptMimeType || null;

  if (!image || typeof image !== "string" || !image.startsWith("data:image/")) {
    return { error: "Debe cargar una foto valida del recibo antes de despachar la venta" };
  }

  if (mimeType && !String(mimeType).startsWith("image/")) {
    return { error: "El archivo del recibo debe ser una imagen" };
  }

  const base64Size = Math.ceil((image.length * 3) / 4);
  if (base64Size > maxDispatchReceiptSize) {
    return { error: "La foto del recibo no debe superar 4 MB" };
  }

  return {
    receipt: {
      image,
      fileName,
      mimeType,
    },
  };
};

const sanitizeSaleForSeller = (sale) => {
  if (!sale) {
    return sale;
  }

  const {
    amount_paid: _amountPaid,
    balance_due: _balanceDue,
    payments: _payments,
    deductedLots: _deductedLots,
    assigneeHistory: _assigneeHistory,
    ...safeSale
  } = sale;

  return safeSale;
};

export const getSales = async (req, res) => {
  try {
    const sellerId = req.user.role === "seller" ? req.user.id : req.query.sellerId;
    const statuses = req.query.statuses
      ? String(req.query.statuses).split(",").map((status) => status.trim()).filter(Boolean)
      : null;
    const sales = await listSales({
      status: req.query.status,
      statuses,
      paymentStatus: req.query.paymentStatus,
      clientId: req.query.clientId,
      sellerId,
      includeAssignedLots: req.query.includeAssignedLots === "true",
    });

    res.json(req.user.role === "seller" ? sales.map(sanitizeSaleForSeller) : sales);
  } catch (error) {
    res.status(500).json({
      message: "Error al obtener ventas",
      error: error.message,
    });
  }
};

export const getSale = async (req, res) => {
  try {
    const sale = await findSaleById(req.params.id);

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (req.user.role === "seller" && sale.seller_id !== req.user.id) {
      return res.status(403).json({ message: "No tiene permisos para ver esta venta" });
    }

    res.json(req.user.role === "seller" ? sanitizeSaleForSeller(sale) : sale);
  } catch (error) {
    res.status(500).json({
      message: "Error al obtener venta",
      error: error.message,
    });
  }
};

export const putSaleCode = async (req, res) => {
  try {
    const code = String(req.body.code || "").trim();

    if (!code) {
      return res.status(400).json({ message: "El codigo de la venta es obligatorio" });
    }

    const result = await updateSaleCode({ id: req.params.id, code });

    if (!result) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (result.duplicate) {
      return res.status(409).json({ message: "Ya existe una venta con ese codigo", data: result.sale });
    }

    const sale = await findSaleById(req.params.id);
    res.json({ message: "Codigo de venta actualizado", data: sale });
  } catch (error) {
    res.status(500).json({
      message: "Error al actualizar codigo de venta",
      error: error.message,
    });
  }
};

export const putSaleBlendOrder = async (req, res) => {
  try {
    const { items } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: "Debe agregar al menos una linea de mezcla" });
    }

    const cleanItems = items.map((item) => ({
      saleItemId: Number(item.saleItemId),
      lotId: Number(item.lotId),
      percentage: toNumber(item.percentage),
      notes: item.notes || null,
    }));

    const invalidItem = cleanItems.find(
      (item) =>
        !Number.isInteger(item.saleItemId) ||
        !Number.isInteger(item.lotId) ||
        !Number.isFinite(item.percentage) ||
        !Number.isInteger(item.percentage) ||
        item.percentage <= 0 ||
        item.percentage > 100
    );

    if (invalidItem) {
      return res.status(400).json({
        message: "Cada linea debe tener producto de venta, lote y porcentaje entero entre 1 y 100",
      });
    }

    const totalsBySaleItem = cleanItems.reduce((totals, item) => {
      totals[item.saleItemId] = (totals[item.saleItemId] || 0) + item.percentage;
      return totals;
    }, {});

    const invalidTotal = Object.values(totalsBySaleItem).find((total) => total !== 100);

    if (invalidTotal !== undefined) {
      return res.status(400).json({
        message: "La mezcla de cada producto debe sumar exactamente 100%",
      });
    }

    const sale = await replaceSaleBlendOrder({
      saleId: req.params.id,
      items: cleanItems,
      createdBy: req.user.id,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Orden de mezcla guardada correctamente",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al guardar orden de mezcla",
      error: error.message,
    });
  }
};

export const putSaleWithoutBlend = async (req, res) => {
  try {
    const result = await markSaleWithoutBlend({ saleId: req.params.id });

    if (!result) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (result.invalidStatus) {
      return res.status(409).json({
        message: "Solo se puede liberar sin mezcla una venta pendiente de decision de laboratorio",
        data: result.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);
    res.json({
      message: "Venta liberada sin mezcla para asignacion y alistamiento en bodega",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al liberar la venta sin mezcla",
      error: error.message,
    });
  }
};

export const putSaleReturnToWarehouse = async (req, res) => {
  try {
    const result = await returnSaleToWarehouseForAssignments({
      saleId: req.params.id,
      notes: req.body.notes,
    });

    if (!result) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (result.invalidStatus) {
      return res.status(409).json({
        message: "Solo se pueden devolver ventas que esten en laboratorio o ensamble",
        data: result.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);
    res.json({
      message: "Venta devuelta a bodega para revisar y asignar lotes",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al devolver venta a bodega",
      error: error.message,
    });
  }
};

export const putSaleReadyForBlend = async (req, res) => {
  try {
    const sale = await markSaleReadyForBlend({
      saleId: req.params.id,
      notes: req.body.notes,
    });

    if (!sale) {
      return res.status(404).json({
        message: "Venta no encontrada o no disponible para enviar a ensamble",
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Venta enviada a laboratorio para definir ensamble",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al enviar venta a ensamble de laboratorio",
      error: error.message,
    });
  }
};

export const putSalePriority = async (req, res) => {
  try {
    const { priority } = req.body;

    if (!["alta", "media", "baja"].includes(priority)) {
      return res.status(400).json({ message: "La prioridad debe ser alta, media o baja" });
    }

    const sale = await updateSaleWarehousePriority({
      saleId: req.params.id,
      priority,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Prioridad actualizada correctamente",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al actualizar prioridad",
      error: error.message,
    });
  }
};

export const putSaleOrderAssignee = async (req, res) => {
  try {
    const assignee = String(req.body.assignee || "").trim();

    if (assignee.length > 120) {
      return res.status(400).json({ message: "El encargado del pedido no puede superar 120 caracteres" });
    }

    const sale = await updateSaleOrderAssignee({
      saleId: req.params.id,
      assignee: assignee || null,
      changedBy: req.user.id,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Encargado de pedido actualizado correctamente",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al actualizar encargado de pedido",
      error: error.message,
    });
  }
};

export const putSaleItemShortage = async (req, res) => {
  try {
    const shortageMarked = Boolean(req.body.shortageMarked);
    const notes = String(req.body.notes || "").trim();
    const markedBy = Number(req.user?.id);

    const item = await updateSaleItemShortage({
      saleId: req.params.id,
      saleItemId: Number(req.params.itemId),
      shortageMarked,
      notes,
      markedBy: Number.isInteger(markedBy) ? markedBy : null,
    });

    if (!item) {
      return res.status(404).json({ message: "Producto de venta no encontrado" });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: shortageMarked
        ? "Producto marcado como faltante para gerencia"
        : "Marca de faltante retirada",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al actualizar faltante del producto",
      error: error.message,
    });
  }
};

export const putSaleLotAssignments = async (req, res) => {
  try {
    const { items, itemAssignees = [] } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: "Debe agregar al menos un lote para registrar la salida" });
    }

    const cleanItems = items.map((item) => ({
      saleItemId: Number(item.saleItemId),
      lotId: Number(item.lotId),
      quantityKg: toNumber(item.quantityKg),
      notes: item.notes || null,
    }));
    const cleanItemAssignees = Array.isArray(itemAssignees)
      ? itemAssignees.map((item) => ({
          saleItemId: Number(item.saleItemId),
          assignee: String(item.assignee || "").trim() || null,
        }))
      : [];

    const invalidItem = cleanItems.find(
      (item) =>
        !Number.isInteger(item.saleItemId) ||
        !Number.isInteger(item.lotId) ||
        !Number.isFinite(item.quantityKg) ||
        item.quantityKg <= 0
    );

    if (invalidItem) {
      return res.status(400).json({
        message: "Cada salida debe tener producto, lote y cantidad mayor a cero",
      });
    }

    const invalidAssignee = cleanItemAssignees.find(
      (item) => !Number.isInteger(item.saleItemId) || (item.assignee && item.assignee.length > 120)
    );

    if (invalidAssignee) {
      return res.status(400).json({
        message: "Cada encargado por cafe debe tener producto valido y maximo 120 caracteres",
      });
    }

    const sale = await replaceSaleLotAssignments({
      saleId: req.params.id,
      items: cleanItems,
      itemAssignees: cleanItemAssignees,
      createdBy: req.user.id,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (sale.invalidStatus) {
      return res.status(409).json({
        message: "No se puede registrar salida de una venta alistada, despachada o anulada",
        data: sale.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Salida registrada y descontada del inventario",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al registrar salida de cafe",
      error: error.message,
    });
  }
};

export const deleteSaleLotAssignment = async (req, res) => {
  try {
    const assignmentId = Number(req.params.assignmentId);

    if (!Number.isInteger(assignmentId)) {
      return res.status(400).json({ message: "Asignacion invalida" });
    }

    const result = await removeSaleLotAssignment({ assignmentId });

    if (!result) {
      return res.status(404).json({ message: "Asignacion no encontrada" });
    }

    if (result.locked) {
      return res.status(409).json({
        message: "No se puede desasignar un lote de una venta alistada, despachada o anulada",
        data: result.assignment,
      });
    }

    res.json({
      message: result.assignment.deducted_at
        ? "Salida desasignada correctamente y cafe devuelto al inventario"
        : "Reserva de lote liberada correctamente",
      data: result.assignment,
    });
  } catch (error) {
    logControllerError(req, error, {
      operation: "deleteSaleLotAssignment",
      assignmentId: req.params.assignmentId,
    });
    res.status(500).json({
      message: "Error al desasignar lote de la venta",
      error: error.message,
    });
  }
};

export const getSaleLotReservations = async (_req, res) => {
  try {
    const reservations = await getOperationalLotReservations();
    res.json(reservations);
  } catch (error) {
    logControllerError("Error al obtener reservas operativas de lotes", error);
    res.status(500).json({
      message: "Error al obtener lotes asignados",
      error: error.message,
    });
  }
};

export const postSaleFromQuote = async (req, res) => {
  try {
    const {
      paymentStatus = "pendiente_pago",
      amountPaid = 0,
      estimatedPaymentDate,
      externalInvoiceReference,
      paymentMethodId,
      paymentReference,
      paidAt,
      notes,
    } = req.body;

    if (!["pagada", "pago_parcial", "pendiente_pago"].includes(paymentStatus)) {
      return res.status(400).json({
        message: "Estado de pago invalido",
      });
    }

    const quote = await findQuoteById(req.params.quoteId);

    if (!quote) {
      return res.status(404).json({ message: "Cotizacion no encontrada" });
    }

    const paid = toNumber(amountPaid);

    if (!Number.isFinite(paid) || paid < 0 || paid > Number(quote.total)) {
      return res.status(400).json({
        message: "El valor pagado debe ser valido y no superar el total",
      });
    }

    if (paymentStatus === "pagada" && paid !== Number(quote.total)) {
      return res.status(400).json({
        message: "Una venta pagada debe tener pagado el total",
      });
    }

    const defaultEstimatedPaymentDate = new Date();
    defaultEstimatedPaymentDate.setDate(defaultEstimatedPaymentDate.getDate() + 3);
    const normalizedEstimatedPaymentDate =
      estimatedPaymentDate || defaultEstimatedPaymentDate.toISOString().slice(0, 10);

    if (paymentMethodId) {
      const paymentMethod = await findPaymentMethodById(paymentMethodId);

      if (!paymentMethod || !paymentMethod.is_active) {
        return res.status(404).json({ message: "Metodo de pago no encontrado o inactivo" });
      }
    }

    const quoteBasedSaleCode = String(quote.code || "").replace(/^COT/i, "VEN");
    const code = quoteBasedSaleCode || await getNextSaleCode();
    const sale = await convertQuoteToSale({
      quoteId: req.params.quoteId,
      code,
      paymentStatus,
      amountPaid: paid,
      estimatedPaymentDate: normalizedEstimatedPaymentDate,
      externalInvoiceReference,
      paymentMethodId,
      paymentReference,
      paidAt,
      notes,
      createdBy: req.user.id,
    });

    if (!sale) {
      return res.status(404).json({ message: "Cotizacion no encontrada" });
    }

    if (sale.invalidQuoteStatus) {
      return res.status(409).json({
        message: "Solo se pueden convertir cotizaciones enviadas o aceptadas",
        data: sale.quote,
      });
    }

    if (sale.invalidQuoteType) {
      return res.status(409).json({
        message: "Una lista de precios no se puede convertir en venta",
        data: sale.quote,
      });
    }

    if (sale.alreadyConverted) {
      return res.status(409).json({
        message: "La cotizacion ya fue convertida en venta",
        saleId: sale.saleId,
      });
    }

    const fullSale = await findSaleById(sale.id);

    res.status(201).json({
      message: "Venta creada y enviada a bodega",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al crear venta desde cotizacion",
      error: error.message,
    });
  }
};

export const postDirectSale = async (req, res) => {
  try {
    const {
      clientId,
      sellerId,
      paymentStatus,
      currency,
      shippingCost = 0,
      amountPaid = 0,
      estimatedDeliveryDate,
      estimatedPaymentDate,
      externalInvoiceReference,
      paymentMethodId,
      paymentReference,
      paidAt,
      notes,
      items,
    } = req.body;

    if (!clientId || !sellerId || !paymentStatus || !currency || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        message: "Cliente, vendedor, estado de pago, moneda e items son obligatorios",
      });
    }

    if (!["pagada", "pago_parcial", "pendiente_pago"].includes(paymentStatus)) {
      return res.status(400).json({ message: "Estado de pago invalido" });
    }

    if (!["COP", "USD"].includes(currency)) {
      return res.status(400).json({ message: "La moneda debe ser COP o USD" });
    }

    const client = await findClientById(clientId);

    if (!client || !client.is_active) {
      return res.status(404).json({ message: "Cliente no encontrado o inactivo" });
    }

    const seller = await findUserById(sellerId);

    if (!seller || !seller.is_active) {
      return res.status(404).json({ message: "Vendedor no encontrado o inactivo" });
    }

    if (!["seller", "admin", "accounting"].includes(seller.role_name)) {
      return res.status(400).json({ message: "La venta debe asignarse a un usuario comercial valido" });
    }

    const cleanItems = [];

    for (const item of items) {
      const quantityKg = toNumber(item.quantityKg);
      const unitPrice = toNumber(item.unitPrice);

      if (!Number.isFinite(quantityKg) || quantityKg <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
        return res.status(400).json({
          message: "Cada item debe tener cantidad mayor a cero y precio valido",
        });
      }

      if (item.lotId) {
        const lot = await findLotById(item.lotId);

        if (!lot || lot.status !== "disponible") {
          return res.status(404).json({ message: "Lote no encontrado o no disponible" });
        }
      }

      if (item.coffeeTypeId) {
        const coffeeType = await findCoffeeTypeById(item.coffeeTypeId);

        if (!coffeeType || !coffeeType.is_active) {
          return res.status(404).json({ message: "Tipo de cafe no encontrado o inactivo" });
        }
      }

      if (item.coffeeProfileId) {
        const profile = await findCoffeeProfileById(item.coffeeProfileId);

        if (!profile || !profile.is_active) {
          return res.status(404).json({ message: "Perfil comercial no encontrado o inactivo" });
        }
      }

      if (!item.lotId && !item.coffeeTypeId && !item.coffeeProfileId) {
        return res.status(400).json({
          message: "Cada item de venta directa debe indicar lote, tipo o perfil",
        });
      }

      cleanItems.push({
        lotId: item.lotId || null,
        coffeeTypeId: item.coffeeTypeId || null,
        coffeeProfileId: item.coffeeProfileId || null,
        description: item.description || null,
        productForm: item.productForm || null,
        processType: item.processType || null,
        variety: item.variety || null,
        quantityKg,
        operationalWeightKg: calculateOperationalKg({
          quantityKg,
          productForm: item.productForm,
          processType: item.processType,
        }),
        unitPrice,
        lineTotal: Number((quantityKg * unitPrice).toFixed(2)),
      });
    }

    const shipping = toNumber(shippingCost);

    if (!Number.isFinite(shipping) || shipping < 0) {
      return res.status(400).json({ message: "El costo de envio debe ser valido" });
    }

    const subtotal = cleanItems.reduce((total, item) => total + item.lineTotal, 0);
    const total = Number((subtotal + shipping).toFixed(2));
    const paid = toNumber(amountPaid);

    if (!Number.isFinite(paid) || paid < 0 || paid > total) {
      return res.status(400).json({
        message: "El valor pagado debe ser valido y no superar el total",
      });
    }

    if (paymentStatus === "pagada" && paid !== total) {
      return res.status(400).json({ message: "Una venta pagada debe tener pagado el total" });
    }

    if (["pago_parcial", "pendiente_pago"].includes(paymentStatus) && !estimatedPaymentDate) {
      return res.status(400).json({
        message: "La fecha estimada de pago es obligatoria si la venta no esta pagada",
      });
    }

    if (paid > 0 && (!paymentMethodId || !paymentReference)) {
      return res.status(400).json({
        message: "Metodo y referencia de pago son obligatorios si hay pago inicial",
      });
    }

    if (paymentMethodId) {
      const paymentMethod = await findPaymentMethodById(paymentMethodId);

      if (!paymentMethod || !paymentMethod.is_active) {
        return res.status(404).json({ message: "Metodo de pago no encontrado o inactivo" });
      }
    }

    const code = await getNextSaleCode();
    const sale = await createDirectSale({
      code,
      clientId,
      sellerId,
      paymentStatus,
      currency,
      subtotal,
      shippingCost: shipping,
      total,
      amountPaid: paid,
      estimatedDeliveryDate,
      estimatedPaymentDate,
      externalInvoiceReference,
      paymentMethodId,
      paymentReference,
      paidAt,
      notes,
      items: cleanItems,
      createdBy: req.user.id,
    });
    const fullSale = await findSaleById(sale.id);

    res.status(201).json({
      message: "Venta directa creada y enviada a bodega",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al crear venta directa",
      error: error.message,
    });
  }
};

export const postSalePayment = async (req, res) => {
  try {
    const {
      amount,
      paymentMethodId,
      paymentReference,
      paidAt,
      notes,
    } = req.body;

    const paymentAmount = toNumber(amount);

    if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ message: "El valor del pago debe ser mayor a cero" });
    }

    if (!paymentMethodId || !paymentReference) {
      return res.status(400).json({
        message: "Metodo de pago y referencia son obligatorios",
      });
    }

    const paymentMethod = await findPaymentMethodById(paymentMethodId);

    if (!paymentMethod || !paymentMethod.is_active) {
      return res.status(404).json({ message: "Metodo de pago no encontrado o inactivo" });
    }

    const sale = await registerSalePayment({
      saleId: req.params.id,
      amount: paymentAmount,
      paymentMethodId,
      paymentReference,
      paidAt: paidAt || new Date(),
      notes,
      registeredBy: req.user.id,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (sale.invalidStatus) {
      return res.status(409).json({
        message: "No se pueden registrar pagos sobre ventas anuladas",
        data: sale.sale,
      });
    }

    if (sale.amountTooHigh) {
      return res.status(409).json({
        message: "El pago no puede superar el saldo pendiente",
        data: sale.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.status(201).json({
      message: "Pago registrado correctamente",
      data: fullSale,
    });
  } catch (error) {
    logControllerError(req, error, {
      operation: "postSalePayment",
      saleId: req.params.id,
    });

    res.status(500).json({
      message: "Error al registrar pago",
      error: error.message,
    });
  }
};

export const putSalePayment = async (req, res) => {
  try {
    const {
      amount,
      paymentMethodId,
      paymentReference,
      paidAt,
      notes,
    } = req.body;

    const paymentAmount = toNumber(amount);

    if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
      return res.status(400).json({ message: "El valor del pago debe ser mayor a cero" });
    }

    if (!paymentMethodId || !paymentReference) {
      return res.status(400).json({
        message: "Metodo de pago y referencia son obligatorios",
      });
    }

    const paymentMethod = await findPaymentMethodById(paymentMethodId);

    if (!paymentMethod || !paymentMethod.is_active) {
      return res.status(404).json({ message: "Metodo de pago no encontrado o inactivo" });
    }

    const sale = await updateSalePayment({
      saleId: req.params.id,
      paymentId: req.params.paymentId,
      amount: paymentAmount,
      paymentMethodId,
      paymentReference,
      paidAt: paidAt || new Date(),
      notes,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (sale.invalidStatus) {
      return res.status(409).json({
        message: "No se pueden editar pagos sobre ventas anuladas",
        data: sale.sale,
      });
    }

    if (sale.paymentNotFound) {
      return res.status(404).json({
        message: "Pago no encontrado",
        data: sale.sale,
      });
    }

    if (sale.amountTooHigh) {
      return res.status(409).json({
        message: "El pago no puede superar el saldo pendiente",
        data: sale.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Pago actualizado correctamente",
      data: fullSale,
    });
  } catch (error) {
    logControllerError(req, error, {
      operation: "putSalePayment",
      saleId: req.params.id,
      paymentId: req.params.paymentId,
    });

    res.status(500).json({
      message: "Error al actualizar pago",
      error: error.message,
    });
  }
};

export const deleteSalePaymentById = async (req, res) => {
  try {
    const sale = await deleteSalePayment({
      saleId: req.params.id,
      paymentId: req.params.paymentId,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (sale.invalidStatus) {
      return res.status(409).json({
        message: "No se pueden reversar pagos sobre ventas anuladas",
        data: sale.sale,
      });
    }

    if (sale.paymentNotFound) {
      return res.status(404).json({
        message: "Pago no encontrado",
        data: sale.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Pago reversado correctamente",
      data: fullSale,
    });
  } catch (error) {
    logControllerError(req, error, {
      operation: "deleteSalePaymentById",
      saleId: req.params.id,
      paymentId: req.params.paymentId,
    });

    res.status(500).json({
      message: "Error al reversar pago",
      error: error.message,
    });
  }
};

export const putSalePendingLaboratory = async (req, res) => {
  try {
    const sale = await findSaleById(req.params.id);

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (!["lote_asignado", "listo_para_ensamble", "ensamble_definido"].includes(sale.status)) {
      return res.status(409).json({
        message: "Solo se pueden enviar a laboratorio ventas con salidas registradas",
        data: sale,
      });
    }

    const hasAssignments = sale.deductedLots?.length > 0 || sale.blendItems?.length > 0;

    if (!hasAssignments) {
      return res.status(409).json({
        message: "Antes de enviar a laboratorio se debe registrar la salida del cafe",
        data: sale,
      });
    }

    const updatedSale = await markSalePendingLaboratory({
      saleId: req.params.id,
      notes: req.body.notes,
    });

    if (!updatedSale) {
      return res.status(409).json({
        message: "No se pudo enviar la venta a laboratorio en su estado actual",
        data: sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Venta enviada a laboratorio para analisis",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al enviar venta a laboratorio",
      error: error.message,
    });
  }
};

export const putSaleLabReview = async (req, res) => {
  try {
    const { status, itemReviews = [], notes } = req.body;

    if (!["aprobada_laboratorio", "ensamble_definido"].includes(status)) {
      return res.status(400).json({
        message: "El estado de laboratorio de la venta no es valido",
      });
    }

    if (status === "ensamble_definido" && !String(notes || "").trim()) {
      return res.status(400).json({
        message: "Para rechazar una venta debe escribir una nota de laboratorio",
      });
    }

    const cleanItemReviews = itemReviews.map((review) => ({
      saleItemId: Number(review.saleItemId),
      humidityPercent: toText(review.humidityPercent),
      aroma: toText(review.aroma),
      flavor: toText(review.flavor),
      sweetness: toText(review.sweetness),
      body: toText(review.body),
      residual: toText(review.residual),
      cleanCup: toText(review.cleanCup),
      score: toText(review.score),
      notes: toText(review.notes),
    }));

    const result = await updateSaleItemReviews({
      saleId: Number(req.params.id),
      itemReviews: cleanItemReviews,
      status,
      notes,
    });

    if (!result) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (result.invalidStatus) {
      return res.status(409).json({
        message: "Solo se pueden revisar ventas pendientes de laboratorio",
        data: result.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message:
        status === "aprobada_laboratorio"
          ? "Analisis de venta aprobado. Bodega ya puede alistar."
          : "Venta devuelta a ensamble para ajustes.",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al guardar analisis de venta",
      error: error.message,
    });
  }
};

export const putSalePrepared = async (req, res) => {
  try {
    const sale = await findSaleById(req.params.id);

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (req.user.role === "admin") {
      const updatedSale = await updateSaleAdminStatusOverride({
        saleId: req.params.id,
        status: "alistada",
        notes: req.body.notes,
        userId: req.user.id,
      });

      if (updatedSale.invalidStatus) {
        return res.status(400).json({ message: "Estado manual no permitido" });
      }

      const fullSale = await findSaleById(req.params.id);

      return res.json({
        message: "Venta marcada como alistada por administracion",
        data: fullSale,
      });
    }

    if (sale.status !== "aprobada_laboratorio") {
      return res.status(409).json({
        message: "La venta debe estar aprobada por laboratorio antes de alistarse",
        data: sale,
      });
    }

    const updatedSale = await updateSaleOperationalStatus({
      saleId: req.params.id,
      status: "alistada",
      notes: req.body.notes,
      userId: req.user.id,
    });

    if (updatedSale.missingAssignments) {
      return res.status(409).json({
        message: "Antes de alistar se deben registrar las salidas de todos los productos de la venta",
        data: updatedSale.sale,
      });
    }

    if (updatedSale.missingLabReview) {
      return res.status(409).json({
        message: "Antes de alistar se debe aprobar el analisis de laboratorio de todos los productos",
        data: updatedSale.sale,
      });
    }

    res.json({
      message: "Venta marcada como alistada",
      data: updatedSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al marcar venta como alistada",
      error: error.message,
    });
  }
};

export const putSaleDispatched = async (req, res) => {
  try {
    const parsedReceipt = parseDispatchReceipt(req.body);

    if (parsedReceipt.error) {
      return res.status(400).json({ message: parsedReceipt.error });
    }

    const sale = await findSaleById(req.params.id);

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (req.user.role === "admin") {
      const updatedSale = await updateSaleAdminStatusOverride({
        saleId: req.params.id,
        status: "despachada",
        notes: req.body.notes,
        userId: req.user.id,
        dispatchReceipt: parsedReceipt.receipt,
      });

      if (updatedSale.invalidStatus) {
        return res.status(400).json({ message: "Estado manual no permitido" });
      }

      const fullSale = await findSaleById(req.params.id);

      return res.json({
        message: "Venta marcada como despachada por administracion",
        data: fullSale,
      });
    }

    if (sale.status !== "alistada") {
      return res.status(409).json({
        message: "Solo se pueden despachar ventas alistadas",
        data: sale,
      });
    }

    const updatedSale = await updateSaleOperationalStatus({
      saleId: req.params.id,
      status: "despachada",
      notes: req.body.notes,
      userId: req.user.id,
      dispatchReceipt: parsedReceipt.receipt,
    });

    if (updatedSale.missingAssignments) {
      return res.status(409).json({
        message: "Antes de despachar se deben registrar las salidas de todos los productos de la venta",
        data: updatedSale.sale,
      });
    }

    res.json({
      message: "Venta marcada como despachada",
      data: updatedSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al marcar venta como despachada",
      error: error.message,
    });
  }
};

export const putSaleAdminStatusOverride = async (req, res) => {
  try {
    const { status, notes } = req.body;

    if (!["pendiente_bodega", "aprobada_laboratorio", "alistada", "despachada"].includes(status)) {
      return res.status(400).json({
        message: "El estado manual de la venta no es valido",
      });
    }

    const parsedReceipt = status === "despachada"
      ? parseDispatchReceipt(req.body)
      : { receipt: null };

    if (parsedReceipt.error) {
      return res.status(400).json({ message: parsedReceipt.error });
    }

    const updatedSale = await updateSaleAdminStatusOverride({
      saleId: Number(req.params.id),
      status,
      notes,
      userId: req.user.id,
      dispatchReceipt: parsedReceipt.receipt,
    });

    if (!updatedSale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (updatedSale.invalidStatus) {
      return res.status(409).json({
        message: "No se puede cambiar manualmente una venta anulada",
        data: updatedSale.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Estado de venta actualizado manualmente por administracion",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al actualizar manualmente la venta",
      error: error.message,
    });
  }
};

export const putSaleCancelled = async (req, res) => {
  try {
    const sale = await cancelSale({
      saleId: req.params.id,
      notes: req.body.notes,
      cancelledBy: req.user.id,
    });

    if (!sale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (sale.alreadyDispatched) {
      return res.status(409).json({
        message: "No se puede anular una venta despachada",
        data: sale.sale,
      });
    }

    if (sale.alreadyCancelled) {
      return res.status(409).json({
        message: "La venta ya estaba anulada",
        data: sale.sale,
      });
    }

    if (sale.invalidStatus) {
      return res.status(409).json({
        message: "La venta no se puede anular en su estado actual",
        data: sale.sale,
      });
    }

    const fullSale = await findSaleById(req.params.id);

    res.json({
      message: "Venta anulada e inventario devuelto correctamente",
      data: fullSale,
    });
  } catch (error) {
    res.status(500).json({
      message: "Error al anular venta",
      error: error.message,
    });
  }
};

export const deleteSale = async (req, res) => {
  try {
    const existingSale = await findSaleById(req.params.id);

    if (!existingSale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (existingSale.status === "despachada") {
      return res.status(409).json({
        message: "No se puede eliminar una venta despachada. Anule el flujo solo si necesita corregir pruebas antes del despacho.",
      });
    }

    if (existingSale.status !== "anulada") {
      const cancelled = await cancelSale({
        saleId: req.params.id,
        notes: "Venta eliminada desde administracion durante pruebas",
        cancelledBy: req.user.id,
      });

      if (cancelled?.alreadyDispatched) {
        return res.status(409).json({
          message: "No se puede eliminar una venta despachada",
          data: cancelled.sale,
        });
      }

      if (cancelled?.invalidStatus) {
        return res.status(409).json({
          message: "La venta no se puede eliminar en su estado actual",
          data: cancelled.sale,
        });
      }
    }

    const deletedSale = await deleteSaleById(req.params.id);

    if (!deletedSale) {
      return res.status(404).json({ message: "Venta no encontrada" });
    }

    if (deletedSale.alreadyDispatched) {
      return res.status(409).json({
        message: "No se puede eliminar una venta despachada",
        data: deletedSale.sale,
      });
    }

    res.json({
      message: "Venta eliminada correctamente para pruebas",
      data: existingSale,
    });
  } catch (error) {
    logControllerError("Error al eliminar venta", error, {
      saleId: req.params.id,
      userId: req.user?.id,
    });

    res.status(500).json({
      message: "Error al eliminar venta",
      error: error.message,
    });
  }
};
