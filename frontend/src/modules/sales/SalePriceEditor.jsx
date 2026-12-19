import { Save, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../../utils/api";

const money = (currency, value) => `${currency} ${Number(value || 0).toLocaleString("es-CO", { maximumFractionDigits: 2 })}`;
const priceBasis = (item) => String(item.price_basis || item.pricing_snapshot?.priceBasis || "kg").toLowerCase();

const SalePriceEditor = ({ sale, onClose, onSaved }) => {
  const [prices, setPrices] = useState(() => Object.fromEntries(sale.items.map(item => [item.id, String(item.unit_price)])));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef(null);
  const savingRef = useRef(false);
  const lines = sale.items.map(item => {
    const price = Number(prices[item.id]);
    const factor = sale.currency === "USD" && priceBasis(item) === "lb" ? 2.2046 : 1;
    return { ...item, price, lineTotal: Number((Number(item.quantity_kg) * price * factor).toFixed(2)) };
  });
  const subtotal = Number(lines.reduce((sum, item) => sum + item.lineTotal, 0).toFixed(2));
  const total = Number((subtotal + Number(sale.shipping_cost || 0)).toFixed(2));
  const paid = Number(sale.amount_paid || 0);
  const invalid = lines.some(item => prices[item.id].trim() === "" || !Number.isFinite(item.price)
    || item.price < 0 || item.price >= 1e12 || Number(item.price.toFixed(2)) !== item.price)
    || !Number.isFinite(total) || total >= 1e12 || total < paid;

  useEffect(() => {
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.querySelector("input")?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);

  const handleKeys = (event) => {
    if (event.key === "Escape" && !savingRef.current) onClose();
    if (event.key !== "Tab") return;
    const controls = [...dialogRef.current.querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled)")];
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  const save = async (event) => {
    event.preventDefault();
    if (savingRef.current || invalid || !reason.trim()) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await apiRequest(`/sales/${sale.id}/prices`, {
        method: "PUT",
        body: JSON.stringify({ expectedUpdatedAt: sale.updated_at, reason: reason.trim(),
          items: lines.map(item => ({ id: item.id, unitPrice: item.price })) }),
      });
      onSaved(response.data);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3" onKeyDown={handleKeys}>
      <form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="sale-price-title"
        onSubmit={save} className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 id="sale-price-title" className="text-base font-semibold text-ink">Editar precios de venta</h2>
            <p className="break-words text-sm text-slate-500">{sale.code} / {sale.client_name}</p>
          </div>
          <button type="button" aria-label="Cerrar edicion de precios" title="Cerrar" disabled={saving}
            className="shrink-0 rounded border border-slate-300 p-2 disabled:opacity-50" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto p-4">
          {error && <p role="alert" className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
          <div className="divide-y divide-slate-200">
            {lines.map(item => (
              <div key={item.id} className="grid min-w-0 gap-3 py-3 first:pt-0 sm:grid-cols-[minmax(0,1fr)_150px_140px] sm:items-end">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-ink">{[item.description, item.coffee_profile_name, item.coffee_type_name].filter(Boolean).join(" - ") || "Cafe"}</p>
                  <p className="text-sm text-slate-500">{Number(item.quantity_kg).toLocaleString("es-CO")} kg / {item.product_form || "-"}</p>
                </div>
                <label className="min-w-0 text-xs font-medium text-slate-600">
                  Precio por {sale.currency === "USD" && priceBasis(item) === "lb" ? "lb" : "kg"} ({sale.currency})
                  <input type="number" min="0" max="999999999999.99" step="0.01" required disabled={saving}
                    aria-label={`Precio del item ${item.id}`} value={prices[item.id]}
                    onChange={event => setPrices(current => ({ ...current, [item.id]: event.target.value }))}
                    className="mt-1 w-full min-w-0 rounded border border-slate-300 px-3 py-2 text-sm text-ink" />
                </label>
                <div className="min-w-0 text-right text-sm">
                  <p className="text-xs text-slate-500">Valor del item</p>
                  <p className="break-words font-semibold text-ink">{money(sale.currency, item.lineTotal)}</p>
                </div>
              </div>
            ))}
          </div>
          <dl className="space-y-2 border-y border-slate-200 py-3 text-sm">
            <div className="flex justify-between gap-3"><dt>Subtotal</dt><dd className="min-w-0 break-words text-right">{money(sale.currency, subtotal)}</dd></div>
            <div className="flex justify-between gap-3"><dt>Envio</dt><dd className="min-w-0 break-words text-right">{money(sale.currency, sale.shipping_cost)}</dd></div>
            <div className="flex justify-between gap-3 font-semibold"><dt>Nuevo total</dt><dd className="min-w-0 break-words text-right">{money(sale.currency, total)}</dd></div>
            <div className="flex justify-between gap-3"><dt>Pagado</dt><dd className="min-w-0 break-words text-right text-emerald-700">{money(sale.currency, paid)}</dd></div>
            <div className="flex justify-between gap-3 font-semibold"><dt>Nuevo saldo</dt><dd className="min-w-0 break-words text-right text-rose-700">{money(sale.currency, Math.max(total - paid, 0))}</dd></div>
          </dl>
          {total < paid && <p role="alert" className="text-sm text-rose-700">El nuevo total no puede ser menor que los pagos registrados.</p>}
          <label className="block text-sm font-medium text-slate-700">
            Motivo de correccion
            <textarea required maxLength={2000} disabled={saving} value={reason} onChange={event => setReason(event.target.value)}
              className="mt-1 min-h-20 w-full rounded border border-slate-300 px-3 py-2 text-sm" />
          </label>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button type="button" disabled={saving} onClick={onClose} className="rounded border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Cancelar</button>
          <button type="submit" disabled={saving || invalid || !reason.trim()}
            className="inline-flex items-center gap-2 rounded bg-leaf px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            <Save size={16} />{saving ? "Guardando..." : "Guardar precios"}
          </button>
        </div>
      </form>
    </div>
  );
};

export default SalePriceEditor;
