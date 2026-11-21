import { Edit3, Save, X } from "lucide-react";
import { useState } from "react";
import { apiRequest } from "../utils/api";

const money = (value) => `COP ${Number(value || 0).toLocaleString("es-CO", { maximumFractionDigits: 2 })}`;

const PayablePaymentEditor = ({ order, onClose, onSaved }) => {
  const [editing, setEditing] = useState(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const nextPaid = Math.round((Number(order.amount_paid) - Number(editing?.amount || 0) + Number(amount || 0)) * 100) / 100;
  const nextBalance = Math.round((Number(order.total) - nextPaid) * 100) / 100;

  const submit = async (event) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0 || nextBalance < 0 || nextPaid < 0) {
      setError("Ingrese un importe valido que no supere el total de la orden.");
      return;
    }
    if (!reason.trim()) { setError("Indique el motivo de la correccion."); return; }
    if (!window.confirm(`Confirma cambiar el abono de ${money(editing.amount)} a ${money(value)}?`)) return;
    setSaving(true); setError(""); setMessage("");
    try {
      const response = await apiRequest(`/payables/${order.id}/payments/${editing.id}`, {
        method: "PUT", body: JSON.stringify({ amount: value, reason: reason.trim(), expectedAmount: Number(editing.amount) }),
      });
      onSaved(response.data);
      setEditing(null); setMessage("Abono corregido. Pagado y saldo actualizados.");
    } catch (requestError) { setError(requestError.message); }
    finally { setSaving(false); }
  };

  return <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/40 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="payment-correction-title" className="my-6 w-full max-w-2xl rounded border border-slate-200 bg-white shadow-xl">
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 p-4">
        <div><h2 id="payment-correction-title" className="text-base font-bold text-ink">Editar abonos</h2><p className="text-sm text-slate-500">{order.code} · {order.supplier_name}</p></div>
        <button type="button" disabled={saving} aria-label="Cerrar edicion de abonos" title="Cerrar" onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-slate-300 text-slate-600"><X size={16} /></button>
      </header>
      <div className="space-y-4 p-4">
        {error && <p role="alert" className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        {message && <p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
        <dl className="grid gap-3 bg-slate-50 p-3 text-sm sm:grid-cols-3">
          <div><dt>Total</dt><dd className="font-semibold">{money(order.total)}</dd></div>
          <div><dt>Pagado</dt><dd className="font-semibold text-leaf">{money(order.amount_paid)}</dd></div>
          <div><dt>Saldo</dt><dd className="font-semibold text-amber-700">{money(order.balance_due)}</dd></div>
        </dl>
        <div className="divide-y divide-slate-200">
          {(order.payments || []).map((payment) => <article key={payment.id} className="py-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 break-words"><p className="font-semibold text-ink">{money(payment.amount)}</p><p>{payment.payment_method_name} · {payment.payment_reference}</p><p className="text-xs text-slate-500">{String(payment.paid_at || "").slice(0, 10)} · Registrado por: {payment.registered_by_name || "Sin registro"}</p></div>
              <button type="button" disabled={saving} aria-label={`Editar abono ${payment.id}`} onClick={() => { setEditing(payment); setAmount(String(payment.amount)); setReason(""); setError(""); setMessage(""); }} className="inline-flex items-center gap-1 rounded border border-amber-300 px-3 py-1 text-xs font-semibold text-amber-800"><Edit3 size={14} /> Editar importe</button>
            </div>
            {(payment.adjustments || []).map((adjustment, index) => <p key={index} className="mt-2 break-words border-l-2 border-amber-300 pl-2 text-xs text-slate-600">Correccion: {money(adjustment.previous_amount)} → {money(adjustment.corrected_amount)} · {adjustment.edited_by_name || "Administrador"} · {new Date(adjustment.edited_at).toLocaleString("es-CO")}<br />{adjustment.reason}</p>)}
          </article>)}
        </div>
        {editing && <form onSubmit={submit} className="space-y-3 border-t border-slate-200 pt-4">
          <h3 className="text-sm font-semibold">Corregir abono de {money(editing.amount)}</h3>
          <label className="block text-sm font-semibold">Importe correcto del abono<input aria-label="Importe correcto del abono" className="mt-1 w-full rounded border border-slate-300 px-3 py-2 font-normal" type="number" min="0.01" step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} disabled={saving} /></label>
          <label className="block text-sm font-semibold">Motivo de la correccion<textarea aria-label="Motivo de la correccion" className="mt-1 min-h-20 w-full rounded border border-slate-300 px-3 py-2 font-normal" required value={reason} onChange={(event) => setReason(event.target.value)} disabled={saving} /></label>
          <p className="text-sm text-slate-600">Pagado corregido: <strong>{money(nextPaid)}</strong> · Saldo corregido: <strong>{money(nextBalance)}</strong></p>
          <div className="flex flex-wrap justify-end gap-2"><button type="button" disabled={saving} onClick={() => { setEditing(null); setError(""); }} className="rounded border border-slate-300 px-3 py-2 text-sm">Cancelar</button><button disabled={saving} className="inline-flex items-center gap-2 rounded bg-leaf px-3 py-2 text-sm font-semibold text-white"><Save size={15} /> Guardar correccion</button></div>
        </form>}
      </div>
    </section>
  </div>;
};

export default PayablePaymentEditor;
