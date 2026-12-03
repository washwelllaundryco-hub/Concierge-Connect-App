import { useState, useEffect, useRef } from "react";
import { useAuth } from "@clerk/clerk-react";
import DeliveryTracker from "./DeliveryTracker";

const STATUS_FLOW = [
  "pending_pickup",
  "awaiting_payment",
  "in_wash",
  "drying",
  "folding",
  "ready",
  "out_for_delivery",
  "delivered",
];

const NEXT_STATUS = {
  pending_pickup:   "awaiting_payment",
  in_wash:          "drying",
  drying:           "folding",
  folding:          "ready",
};

const STATUS_LABEL = {
  pending_pickup:   "Awaiting Pickup",
  awaiting_payment: "Payment Pending",
  in_wash:          "In Wash",
  drying:           "Drying",
  folding:          "Folding",
  ready:            "Ready for Dispatch",
  out_for_delivery: "Out for Delivery",
  delivered:        "Delivered",
};

const STATUS_COLOR = {
  pending_pickup:   "border-gray-300 bg-gray-50",
  awaiting_payment: "border-yellow-300 bg-yellow-50",
  in_wash:          "border-blue-300 bg-blue-50",
  drying:           "border-purple-300 bg-purple-50",
  folding:          "border-indigo-300 bg-indigo-50",
  ready:            "border-green-300 bg-green-50",
  out_for_delivery: "border-teal-300 bg-teal-50",
  delivered:        "border-green-500 bg-green-100",
};

const TIERS = [
  { maxLbs: 15, name: "Essential Load",  price: 68 },
  { maxLbs: 30, name: "Standard Load",   price: 88 },
  { maxLbs: 50, name: "Premium Load",    price: 128 },
  { maxLbs: 75, name: "Executive Load",  price: 188 },
  { maxLbs: 999,name: "Bulk Service",    price: 245 },
];
// Hotel tier prices INCLUDE delivery — no extra delivery fee
const DELIVERY_FEE = 0;

function getTier(lbs) {
  return TIERS.find(t => lbs <= t.maxLbs) || TIERS[TIERS.length - 1];
}

const BLANK_MANUAL = { firstName:"", lastName:"", phone:"", accountType:"residential", companyName:"", pickupAddress:"", postalCode:"", specialInstructions:"", scheduledPickupAt:"", asap:true, dropoffOnly:false };

export default function TechnicianDashboard() {
  const { getToken } = useAuth();
  const [orders, setOrders]       = useState([]);
  const [loading, setLoading]     = useState(true);
  const [weighModal, setWeighModal] = useState(null);  // order being weighed
  const [weight, setWeight]       = useState("");
  const [sendingPayment, setSendingPayment] = useState(false);
  const [updating, setUpdating]   = useState({});
  const [photoUploading, setPhotoUploading] = useState({});
  const pollRef = useRef(null);
  const fileInputRef = useRef(null);
  const [photoOrderId, setPhotoOrderId] = useState(null);
  const [showManual, setShowManual] = useState(false);
  const [manualForm, setManualForm] = useState(BLANK_MANUAL);
  const [manualSubmitting, setManualSubmitting] = useState(false);

  async function fetchOrders() {
    try {
      const token = await getToken();
      const res = await fetch("/api/orders/active", {
        headers: { Authorization: "Bearer " + token }
      });
      if (res.ok) { const d = await res.json(); setOrders(d.orders || []); }
    } catch(e) { console.error(e); } finally { setLoading(false); }
  }

  useEffect(() => {
    fetchOrders();
    pollRef.current = setInterval(fetchOrders, 15000);
    return () => clearInterval(pollRef.current);
  }, []);

  async function submitManualOrder() {
    if (!manualForm.firstName.trim()) return alert("First name is required.");
    if (!manualForm.phone.trim())     return alert("Phone number is required — payment link is sent here after weighing.");
    if (manualForm.accountType === "business" && !manualForm.companyName.trim()) return alert("Company name is required for business orders.");
    if (!manualForm.dropoffOnly && !manualForm.pickupAddress.trim()) return alert("Pickup address is required so we can send a driver. Check 'Drop-off only' if the customer is bringing it in.");
    if (!manualForm.dropoffOnly && !manualForm.postalCode.trim()) return alert("Postal code is required for the Uber driver.");
    setManualSubmitting(true);
    try {
      const token = await getToken();
      const res = await fetch("/api/orders/create", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({
          firstName: manualForm.firstName.trim(),
          lastName:  manualForm.lastName.trim(),
          phone:     manualForm.phone.trim(),
          roomNumber: manualForm.dropoffOnly ? null : (manualForm.pickupAddress.trim() + (manualForm.postalCode.trim() ? ", Toronto " + manualForm.postalCode.trim().toUpperCase() : "")) || null,
          accountType: manualForm.accountType,
          companyName: manualForm.accountType === "business" ? manualForm.companyName.trim() : null,
          specialInstructions: manualForm.specialInstructions.trim() || null,
          scheduledPickupAt: !manualForm.asap && !manualForm.dropoffOnly && manualForm.scheduledPickupAt ? new Date(manualForm.scheduledPickupAt).toISOString() : null,
          tier: "Standard Load",
          placedBy: "tech",
          dropoffOnly: manualForm.dropoffOnly,
        }),
      });
      const d = await res.json();
      if (!res.ok) { alert(d.error || "Failed to place order."); return; }
      setShowManual(false);
      setManualForm(BLANK_MANUAL);
      fetchOrders();
      alert("✅ Order " + d.orderNumber + " placed! Tech notified by SMS.");
    } catch(e) { alert("Error: " + e.message); } finally { setManualSubmitting(false); }
  }

  async function patchStatus(orderId, body) {
    setUpdating(u => ({ ...u, [orderId]: true }));
    try {
      const token = await getToken();
      const res = await fetch("/api/orders/" + orderId + "/status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      if (!res.ok) { const d = await res.json(); alert(d.error || "Update failed."); return; }
      await fetchOrders();
    } catch(e) { alert("Error: " + e.message); } finally {
      setUpdating(u => ({ ...u, [orderId]: false }));
    }
  }

  async function cancelOrder(orderId) {
    if (!window.confirm("Cancel this order? Any active Uber driver will also be cancelled.")) return;
    setUpdating(u => ({ ...u, [orderId]: true }));
    try {
      const token = await getToken();
      const res = await fetch("/api/orders/" + orderId + "/status", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
      });
      if (!res.ok) { const d = await res.json(); alert(d.error || "Cancel failed."); return; }
      await fetchOrders();
    } catch(e) { alert("Error: " + e.message); } finally {
      setUpdating(u => ({ ...u, [orderId]: false }));
    }
  }

  async function dispatchReturn(orderId, order) {
    setUpdating(u => ({ ...u, [orderId]: true }));
    try {
      const token = await getToken();
      const res = await fetch("/api/orders/" + orderId + "/manage?action=dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({
          direction: "return",
          dropoffName: order.guestName || "Guest",
          dropoffPhone: order.phone || "",
          dropoffAddress: order.dropoffAddress || (order.hotelName ? order.hotelName + ", Toronto, ON" : "Hotel"),
        }),
      });
      const d = await res.json();
      if (!res.ok) { alert(d.error || "Dispatch failed."); return; }
      await fetchOrders();
      alert("Uber driver dispatched! Tracking: " + (d.trackingUrl || "see Uber dashboard"));
    } catch(e) { alert("Error: " + e.message); } finally {
      setUpdating(u => ({ ...u, [orderId]: false }));
    }
  }

  async function handlePhotoUpload(e) {
    const file = e.target.files?.[0];
    if (!file || !photoOrderId) return;
    setPhotoUploading(u => ({ ...u, [photoOrderId]: true }));
    try {
      const token = await getToken();
      // Read file as base64
      const dataUrl = await new Promise((ok, fail) => {
        const r = new FileReader();
        r.onload = () => ok(r.result);
        r.onerror = fail;
        r.readAsDataURL(file);
      });
      const res = await fetch("/api/orders/" + photoOrderId + "/manage?action=photos", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ photoData: dataUrl, photoType: "tech", filename: file.name }),
      });
      const d = await res.json();
      if (!res.ok) { alert(d.error || "Photo upload failed."); return; }
      alert("✅ Photo saved!");
    } catch (e) { alert("Error: " + e.message); } finally {
      setPhotoUploading(u => ({ ...u, [photoOrderId]: false }));
      setPhotoOrderId(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function confirmWeight() {
    if (sendingPayment) return;  // prevent double-submit
    const lbs = parseFloat(weight);
    if (!lbs || lbs <= 0) return alert("Enter a valid weight.");
    setSendingPayment(true);
    try {
      await patchStatus(weighModal.id, { status: "awaiting_payment", weight: lbs });
      setWeighModal(null);
      setWeight("");
    } finally {
      setSendingPayment(false);
    }
  }

  const tier = weight ? getTier(parseFloat(weight) || 0) : null;

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-washwell-black px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <img src="/logo.png" alt="Washwell" className="h-10 w-10 rounded-xl bg-white p-1" />
          <div>
            <p className="text-white font-bold text-sm leading-tight font-display">Washwell Technician</p>
            <p className="text-washwell-gray text-xs leading-tight">Active orders · auto-refreshes every 15s</p>
          </div>
        </div>
        <button onClick={() => setShowManual(true)}
          className="bg-washwell-green text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-washwell-green-dark font-display">
          + New Order
        </button>
      </header>

      <main className="p-4 max-w-3xl mx-auto space-y-4">
        {loading ? (
          <p className="text-gray-400 text-sm text-center py-10">Loading…</p>
        ) : orders.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-10 text-center text-gray-400">
            <p className="text-4xl mb-3">✅</p>
            <p>No active orders right now.</p>
          </div>
        ) : orders.map(o => {
          const busy = updating[o.id];
          const next = NEXT_STATUS[o.status];
          return (
            <div key={o.id} className={"rounded-xl border-2 p-4 " + (STATUS_COLOR[o.status] || "border-gray-200 bg-white")}>
              <div className="flex items-start justify-between mb-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-gray-900">{o.guestName}</span>
                    {o.roomNumber && <span className="text-xs bg-white/60 px-2 py-0.5 rounded-full text-gray-600">Room {o.roomNumber}</span>}
                    <span className="text-xs text-gray-400">#{o.orderNumber}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs text-gray-500 mt-0.5">
                    {o.accountType === "business" && o.companyName && (
                      <span className="bg-blue-100 text-blue-700 font-semibold px-2 py-0.5 rounded-full">🏢 {o.companyName}</span>
                    )}
                    {o.paymentMethod === "invoice" && (
                      <span className="bg-purple-100 text-purple-700 font-semibold px-2 py-0.5 rounded-full">📋 Invoice</span>
                    )}
                    {o.hotelName && <span>🏨 {o.hotelName}</span>}
                    {o.phone     && <span>📱 {o.phone}</span>}
                    {o.tier      && <span>📦 {o.tier}</span>}
                    {o.totalWeightLbs && <span>⚖️ {o.totalWeightLbs} lbs</span>}
                    {o.totalAmount    && <span>💳 ${parseFloat(o.totalAmount).toFixed(2)} CAD</span>}
                  </div>
                  {o.specialInstructions && (
                    <p className="text-xs text-gray-500 mt-1 italic">📝 {o.specialInstructions}</p>
                  )}
                </div>
                <span className="text-xs font-semibold bg-white/70 px-2 py-1 rounded-full text-gray-700 ml-2 shrink-0">
                  {STATUS_LABEL[o.status] || o.status}
                </span>
              </div>

              <div className="flex flex-wrap gap-2 mt-3">
                {/* Step 1: weigh to trigger payment */}
                {o.status === "pending_pickup" && (
                  <button onClick={() => { setWeighModal(o); setWeight(""); }} disabled={busy}
                    className="bg-yellow-500 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-yellow-600 disabled:opacity-50">
                    ⚖️ Enter Weight &amp; Send Payment Link
                  </button>
                )}

                {/* Step 2: payment pending */}
                {o.status === "awaiting_payment" && (
                  o.paymentMethod === "invoice" ? (
                    <span className="text-xs text-blue-700 bg-blue-100 px-3 py-2 rounded-lg">
                      📋 Invoice account — amount recorded, billed monthly
                    </span>
                  ) : (
                    <span className="text-xs text-yellow-700 bg-yellow-100 px-3 py-2 rounded-lg">
                      ⏳ Waiting for customer payment…
                    </span>
                  )
                )}

                {/* Steps 3-5: in_wash → drying → folding */}
                {next && o.status !== "pending_pickup" && (
                  <button onClick={() => patchStatus(o.id, { status: next })} disabled={busy}
                    className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50">
                    {busy ? "Updating…" : "→ " + (STATUS_LABEL[next] || next)}
                  </button>
                )}

                {/* Step 6: dispatch Uber return driver */}
                {o.status === "ready" && (
                  <button onClick={() => dispatchReturn(o.id, o)} disabled={busy}
                    className="bg-teal-600 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-teal-700 disabled:opacity-50">
                    {busy ? "Dispatching…" : "🚗 Dispatch Return Driver"}
                  </button>
                )}

                {o.status === "out_for_delivery" && (
                  <span className="text-xs text-teal-700 bg-teal-100 px-3 py-2 rounded-lg">
                    🚗 Driver en route to guest
                  </span>
                )}

                {/* Delivery tracker — show on pickup and return legs */}
                {["pending_pickup", "out_for_delivery"].includes(o.status) && (
                  <div className="w-full mt-2">
                    <DeliveryTracker orderId={o.id} />
                  </div>
                )}

                {/* Cancel order */}
                {!["delivered", "cancelled"].includes(o.status) && (
                  <button onClick={() => cancelOrder(o.id)} disabled={busy}
                    className="bg-red-50 text-red-600 border border-red-200 px-3 py-2 rounded-lg text-xs font-medium hover:bg-red-100 disabled:opacity-50">
                    ✕ Cancel Order
                  </button>
                )}

                {/* Photo upload — available for any active order past pickup */}
                {!["pending_pickup", "out_for_delivery", "delivered", "cancelled"].includes(o.status) && (
                  <button
                    onClick={() => { setPhotoOrderId(o.id); setTimeout(() => fileInputRef.current?.click(), 50); }}
                    disabled={photoUploading[o.id]}
                    className="bg-gray-100 text-gray-600 px-3 py-2 rounded-lg text-xs font-medium hover:bg-gray-200 disabled:opacity-50">
                    {photoUploading[o.id] ? "Uploading…" : "📷 Add Photo"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </main>

      {/* Hidden file input for photo upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handlePhotoUpload}
      />

      {/* Manual order modal */}
      {showManual && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={e=>{if(e.target===e.currentTarget){setShowManual(false);setManualForm(BLANK_MANUAL);}}}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 overflow-y-auto max-h-[90vh]">
            <h3 className="text-lg font-bold text-gray-900 mb-1">New Manual Order</h3>
            <p className="text-xs text-gray-400 mb-4">Phone-in or walk-in customer · payment link sent via SMS after weighing</p>

            {/* Account type toggle */}
            <div className="flex gap-2 mb-4 bg-gray-100 rounded-xl p-1">
              {["residential","business"].map(t => (
                <button key={t} type="button"
                  onClick={() => setManualForm(p => ({ ...p, accountType: t }))}
                  className={"flex-1 py-2 rounded-lg text-sm font-semibold transition-all " + (manualForm.accountType === t ? "bg-washwell-green text-white" : "text-gray-600 hover:text-gray-900")}>
                  {t === "residential" ? "🏠 Residential" : "🏢 Business"}
                </button>
              ))}
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">First Name <span className="text-red-500">*</span></label>
                  <input type="text" value={manualForm.firstName} onChange={e=>setManualForm(p=>({...p,firstName:e.target.value}))} placeholder="Jane"
                    className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">Last Name</label>
                  <input type="text" value={manualForm.lastName} onChange={e=>setManualForm(p=>({...p,lastName:e.target.value}))} placeholder="Smith"
                    className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
                </div>
              </div>

              {manualForm.accountType === "business" && (
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">Company Name <span className="text-red-500">*</span></label>
                  <input type="text" value={manualForm.companyName} onChange={e=>setManualForm(p=>({...p,companyName:e.target.value}))} placeholder="Acme Corp"
                    className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">Phone Number <span className="text-red-500">*</span></label>
                <input type="tel" value={manualForm.phone} onChange={e=>setManualForm(p=>({...p,phone:e.target.value}))} placeholder="+1 416 555 0100"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
                <p className="text-xs text-gray-400 mt-0.5">Payment link sent here after weighing</p>
              </div>

              {/* Drop-off only toggle */}
              <label className="flex items-center gap-3 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 cursor-pointer">
                <input type="checkbox" checked={manualForm.dropoffOnly} onChange={e=>setManualForm(p=>({...p,dropoffOnly:e.target.checked,asap:true,scheduledPickupAt:""}))}
                  className="w-4 h-4 accent-washwell-green" />
                <div>
                  <p className="text-sm font-semibold text-gray-800">Drop-off only</p>
                  <p className="text-xs text-gray-400">Customer is bringing laundry to us — no Uber pickup needed</p>
                </div>
              </label>

              {!manualForm.dropoffOnly && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">Street Address</label>
                    <input type="text" value={manualForm.pickupAddress} onChange={e=>setManualForm(p=>({...p,pickupAddress:e.target.value}))}
                      placeholder={manualForm.accountType === "business" ? "123 King St W, Suite 400" : "123 Main St, Apt 4B"}
                      className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
                  </div>
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <label className="block text-xs font-semibold text-gray-600 mb-1">City</label>
                      <input type="text" value="Toronto" disabled className="w-full border rounded-lg px-3 py-2 text-sm bg-gray-50 text-gray-400" />
                    </div>
                    <div className="w-32">
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Postal Code *</label>
                      <input type="text" value={manualForm.postalCode} onChange={e=>setManualForm(p=>({...p,postalCode:e.target.value}))}
                        placeholder="M5A 1A1" maxLength={7}
                        className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400 uppercase" />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">Pickup Time</label>
                    <div className="flex gap-2 mb-2">
                      <button type="button" onClick={() => setManualForm(p=>({...p,asap:true,scheduledPickupAt:""}))}
                        className={"flex-1 py-2 rounded-lg text-sm font-medium border transition-all " + (manualForm.asap ? "bg-green-600 text-white border-green-600" : "bg-white text-gray-600 border-gray-200")}>
                        ASAP
                      </button>
                      <button type="button" onClick={() => { const d=new Date(); d.setHours(d.getHours()+2,0,0,0); setManualForm(p=>({...p,asap:false,scheduledPickupAt:d.toISOString().slice(0,16)})); }}
                        className={"flex-1 py-2 rounded-lg text-sm font-medium border transition-all " + (!manualForm.asap ? "bg-green-600 text-white border-green-600" : "bg-white text-gray-600 border-gray-200")}>
                        Schedule
                      </button>
                    </div>
                    {!manualForm.asap && (
                      <input type="datetime-local" value={manualForm.scheduledPickupAt}
                        onChange={e=>setManualForm(p=>({...p,scheduledPickupAt:e.target.value}))}
                        min={new Date(Date.now()+30*60000).toISOString().slice(0,16)}
                        className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
                    )}
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">Special Instructions</label>
                <input type="text" value={manualForm.specialInstructions} onChange={e=>setManualForm(p=>({...p,specialInstructions:e.target.value}))}
                  placeholder="Cold wash, no scent, hang dry…"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-400" />
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button onClick={()=>{setShowManual(false);setManualForm(BLANK_MANUAL);}}
                className="flex-1 border border-gray-200 text-gray-600 py-2.5 rounded-xl text-sm font-medium hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={submitManualOrder} disabled={manualSubmitting || !manualForm.firstName || !manualForm.phone}
                className="flex-1 bg-washwell-green text-white py-2.5 rounded-xl text-sm font-semibold hover:bg-washwell-green-dark disabled:opacity-50">
                {manualSubmitting ? "Placing…" : "Place Order →"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Weight modal */}
      {weighModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Enter Laundry Weight</h3>
            <p className="text-sm text-gray-500 mb-4">
              For <strong>{weighModal.guestName}</strong> — this will determine the tier and send a Stripe payment link to {weighModal.phone || "customer's phone"}.
            </p>
            <div className="mb-3">
              <label className="block text-xs font-semibold text-gray-600 mb-1">Weight (lbs)</label>
              <input type="number" min="0.1" step="0.1" value={weight} onChange={e=>setWeight(e.target.value)} autoFocus
                placeholder="e.g. 18.5" className="w-full border-2 rounded-xl px-4 py-3 text-lg font-mono focus:outline-none focus:ring-2 focus:ring-yellow-400" />
            </div>
            {tier && (
              <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 mb-4 text-sm">
                <p className="font-semibold text-yellow-800">{tier.name}</p>
                <p className="text-yellow-700">Total: <strong>${tier.price} CAD</strong> (delivery included)</p>
              </div>
            )}
            <div className="flex gap-3">
              <button onClick={() => { setWeighModal(null); setWeight(""); }}
                className="flex-1 border border-gray-200 text-gray-600 py-2.5 rounded-xl text-sm font-medium hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={confirmWeight} disabled={!weight || parseFloat(weight) <= 0 || sendingPayment}
                className="flex-1 bg-yellow-500 text-white py-2.5 rounded-xl text-sm font-semibold hover:bg-yellow-600 disabled:opacity-50">
                {sendingPayment ? "Sending…" : "Send Payment Link →"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
