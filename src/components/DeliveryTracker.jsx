// DeliveryTracker — shows Uber driver info + live tracking link for any order
// Polls /api/orders/:orderId/manage?action=dispatch every 20s
// Works in guest, tech, and concierge portals
import { useState, useEffect } from "react";

export default function DeliveryTracker({ orderId, token = null }) {
  const [delivery, setDelivery] = useState(null);
  const [loading, setLoading]   = useState(true);

  async function fetchDelivery() {
    try {
      const headers = token ? { Authorization: "Bearer " + token } : {};
      const r = await fetch(`/api/orders/${orderId}/manage?action=dispatch`, { headers });
      if (r.ok) {
        const d = await r.json();
        setDelivery(d.delivery || null);
      }
    } catch {}
    setLoading(false);
  }

  useEffect(() => {
    if (!orderId) return;
    fetchDelivery();
    const t = setInterval(fetchDelivery, 20000);
    return () => clearInterval(t);
  }, [orderId]);

  if (loading) return (
    <div className="bg-washwell-cream rounded-2xl border-2 border-washwell-gray-light p-4 flex items-center gap-3">
      <div className="w-5 h-5 border-2 border-washwell-green border-t-transparent rounded-full animate-spin shrink-0" />
      <p className="text-sm text-washwell-gray">Loading driver info…</p>
    </div>
  );

  if (!delivery) return (
    <div className="bg-washwell-cream rounded-2xl border-2 border-washwell-gray-light p-4 text-center">
      <p className="text-sm text-washwell-gray">🚗 Waiting for driver to be assigned…</p>
    </div>
  );

  const eta = delivery.estimated_delivery_time
    ? (() => {
        const mins = Math.max(0, Math.ceil((new Date(delivery.estimated_delivery_time) - Date.now()) / 60000));
        return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
      })()
    : null;

  const statusLabel = {
    pending:               "Finding a driver…",
    pickup:                "Driver heading to pickup",
    picked_up:             "Laundry picked up",
    dropoff:               "On the way to you",
    delivered:             "Delivered! ✅",
    cancelled:             "Cancelled",
    returned:              "Returned",
  }[delivery.status] || delivery.status || "In progress";

  return (
    <div className="bg-white rounded-2xl border-2 border-washwell-green/30 p-4 space-y-3">
      {/* Status row */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 bg-washwell-green rounded-full animate-pulse" />
          <span className="text-sm font-semibold text-washwell-green-dark">{statusLabel}</span>
        </div>
        {eta && (
          <span className="text-xs font-bold bg-washwell-green text-white px-3 py-1 rounded-full">
            ETA {eta}
          </span>
        )}
      </div>

      {/* Driver info */}
      {delivery.courier_name && (
        <div className="flex items-center gap-3 bg-washwell-cream rounded-xl p-3">
          <div className="w-10 h-10 rounded-full bg-washwell-black flex items-center justify-center text-white text-lg shrink-0">
            👤
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-bold text-washwell-black text-sm">{delivery.courier_name}</p>
            <p className="text-xs text-washwell-gray">Your Driver</p>
          </div>
          {delivery.courier_phone && (
            <a href={`tel:${delivery.courier_phone}`}
              className="shrink-0 bg-washwell-green text-white text-xs font-bold px-3 py-1.5 rounded-xl hover:bg-washwell-green-dark transition-colors">
              📞 Call
            </a>
          )}
        </div>
      )}

      {/* Live tracking button */}
      {delivery.tracking_url && (
        <a href={delivery.tracking_url} target="_blank" rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 w-full bg-washwell-black text-white font-bold py-3 rounded-xl hover:opacity-90 transition-opacity text-sm">
          🗺️ Track Live on Uber
        </a>
      )}
    </div>
  );
}
