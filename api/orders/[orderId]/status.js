// PATCH /api/orders/:orderId/status
// - awaiting_payment + weight → create Stripe checkout, SMS customer
// - ready → check if payment_verified → dispatch Uber leg 2 immediately
import { sql } from "@vercel/postgres";
import { notifyCustomerPaymentRequest } from "../../../src/lib/notifications.js";
import { dispatchUber, cancelDelivery } from "../../../src/lib/uber.js";

// Hotel tiered flat rates (delivery included, no service fee)
const HOTEL_TIERS = [
  { maxLbs: 15,  name: "Essential Load", price: 68  },
  { maxLbs: 30,  name: "Standard Load",  price: 88  },
  { maxLbs: 50,  name: "Premium Load",   price: 128 },
  { maxLbs: 75,  name: "Executive Load", price: 188 },
  { maxLbs: 999, name: "Bulk Service",   price: 245 },
];
function getHotelTier(lbs) { return HOTEL_TIERS.find(t => lbs <= t.maxLbs) || HOTEL_TIERS[HOTEL_TIERS.length - 1]; }

// Residential per-lb rates (after $49 base for first 15 lbs)
const RES_RATES = {
  "Clothing":             2.75,
  "Mixed Bag":            2.85,
  "Bedding":              3.00,
  "Mats & Washable Rugs": 3.25,
};
const RES_BASE_PRICE = 49.00;
const RES_BASE_LBS   = 15;
function getResPrice(lbs, tierName) {
  const rate = RES_RATES[tierName] || 2.75;
  return lbs <= RES_BASE_LBS ? RES_BASE_PRICE : RES_BASE_PRICE + (lbs - RES_BASE_LBS) * rate;
}

// Business per-lb rates (25 lb minimum, no flat base)
const BIZ_STD_RATE = 2.90;
const BIZ_HVY_RATE = 3.25;

// Service fee for residential & business (not hotel)
const SERVICE_FEE = 3.50;

export default async function handler(req, res) {
  const { orderId } = req.query;
  if (!orderId) return res.status(400).json({ error: "orderId required" });

  if (req.method === "DELETE") {
    // Cancel order + any active Uber deliveries
    const row = await sql`SELECT uber_pickup_id, uber_return_id FROM laundry_orders WHERE id=${orderId}`;
    const o = row.rows[0];
    if (o) {
      if (o.uber_pickup_id) cancelDelivery(o.uber_pickup_id).catch(e => console.error("Uber pickup cancel:", e.message));
      if (o.uber_return_id) cancelDelivery(o.uber_return_id).catch(e => console.error("Uber return cancel:", e.message));
    }
    await sql`UPDATE laundry_orders SET status='cancelled', updated_at=NOW() WHERE id=${orderId}`;
    return res.json({ success: true });
  }
  if (req.method !== "PATCH") return res.status(405).end();

  const { status, weight } = req.body;
  if (!status) return res.status(400).json({ error: "status required" });

  try {
    // === WEIGH → send payment link ===
    if (status === "awaiting_payment" && weight) {
      const lbs = parseFloat(weight);

      const prev = await sql`
        SELECT lo.order_number, lo.payment_method, lo.account_type, lo.company_name,
               lo.guest_phone, lo.custom_rate_standard, lo.custom_rate_heavy, lo.tier,
               COALESCE(lo.guest_first_name, u.first_name, 'Guest') AS fn,
               COALESCE(lo.guest_phone, u.phone) AS phone
        FROM laundry_orders lo
        LEFT JOIN hotel_guests hg ON lo.guest_id = hg.id
        LEFT JOIN users u ON hg.user_id = u.id
        WHERE lo.id = ${orderId}
      `;
      const o = prev.rows[0];
      if (!o) return res.status(404).json({ error: "Order not found" });

      const isHotel    = !o.account_type || o.account_type === "hotel" || o.account_type === "concierge";
      const isBusiness = o.account_type === "business";
      const isRes      = o.account_type === "residential" || o.account_type === "guest";

      // Enforce 25 lb minimum for business orders
      if (isBusiness && lbs < 25) {
        return res.status(400).json({ error: "Business orders have a 25 lb minimum. This order is " + lbs + " lbs." });
      }

      // ── Calculate laundry cost ──────────────────────────────────────────────
      let laundryAmount, tierName;

      if (isHotel) {
        const tier = getHotelTier(lbs);
        laundryAmount = tier.price;
        tierName = tier.name;
      } else if (isBusiness) {
        const stdRate = parseFloat(o.custom_rate_standard) || BIZ_STD_RATE;
        const hvyRate = parseFloat(o.custom_rate_heavy)    || BIZ_HVY_RATE;
        const rate    = (o.tier || "").toLowerCase().includes("heavy") ? hvyRate : stdRate;
        laundryAmount = lbs * rate;
        tierName      = o.tier || "Standard Items";
      } else {
        // Residential: $49 base for first 15 lbs, per-lb after
        laundryAmount = getResPrice(lbs, o.tier);
        tierName      = o.tier || "Clothing";
      }

      // ── Delivery fee (residential & business only) ──────────────────────────
      let deliveryFee = 0;
      let pickupFee   = 0;
      if (!isHotel) {
        await sql`CREATE TABLE IF NOT EXISTS uber_deliveries (
          id SERIAL PRIMARY KEY, order_id UUID REFERENCES laundry_orders(id),
          uber_delivery_id TEXT, status TEXT, tracking_url TEXT,
          courier_name TEXT, courier_phone TEXT, estimated_delivery_time TIMESTAMPTZ,
          pickup_fee NUMERIC(10,2) DEFAULT 0,
          raw_data JSONB, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
        )`;
        const uberRow = await sql`
          SELECT pickup_fee FROM uber_deliveries
          WHERE order_id = ${orderId} AND pickup_fee > 0
          ORDER BY created_at DESC LIMIT 1
        `;
        pickupFee   = parseFloat(uberRow.rows[0]?.pickup_fee || 0);
        // Flat delivery fee until Uber dispatch is restored. Set DELIVERY_FEE_FLAT=0 in Vercel to go back to Uber-based pricing.
        const flat  = parseFloat(process.env.DELIVERY_FEE_FLAT ?? "15");
        deliveryFee = flat > 0 ? flat : (pickupFee > 0 ? pickupFee * 2 : 0);
      }

      // ── Total ───────────────────────────────────────────────────────────────
      // Service fee paused until Uber dispatch is restored. Set SERVICE_FEE_ENABLED=true in Vercel to bring it back.
      const serviceFee = (isHotel || process.env.SERVICE_FEE_ENABLED !== "true") ? 0 : SERVICE_FEE;
      // 13% Ontario HST on laundry + delivery only, not the service fee (residential & business only)
      const HST_RATE  = parseFloat(process.env.TAX_RATE ?? "0.13");
      const taxAmount = isHotel ? 0 : Math.round((laundryAmount + deliveryFee) * HST_RATE * 100) / 100;
      const grandTotal = (laundryAmount + deliveryFee + serviceFee + taxAmount).toFixed(2);

      // ── Invoice-method businesses: skip Stripe ──────────────────────────────
      if (o.payment_method === "invoice") {
        await sql`
          UPDATE laundry_orders
          SET status = 'in_wash',
              total_weight_lbs = ${lbs},
              tier = ${tierName},
              total_amount = ${parseFloat(grandTotal)},
              delivery_fee = ${deliveryFee},
              payment_verified = false,
              updated_at = NOW()
          WHERE id = ${orderId}
        `;
        return res.json({ success: true, tier: tierName, total: grandTotal, paymentMethod: "invoice", message: "Invoice account — amount recorded, no payment link sent" });
      }

      // ── Stripe checkout ─────────────────────────────────────────────────────
      let checkoutUrl = null;
      if (process.env.STRIPE_SECRET_KEY) {
        try {
          const params = new URLSearchParams({
            "payment_method_types[0]": "card",
            "mode": "payment",
            "client_reference_id": String(orderId),
            "success_url": (process.env.CONCIERGE_APP_URL || "https://concierge-connect-app.vercel.app") + "/track/" + orderId + "?payment=success",
            "cancel_url":  (process.env.CONCIERGE_APP_URL || "https://concierge-connect-app.vercel.app") + "/track/" + orderId,
            // Line item 1: laundry
            "line_items[0][price_data][currency]": "cad",
            "line_items[0][price_data][unit_amount]": String(Math.round(laundryAmount * 100)),
            "line_items[0][price_data][product_data][name]": tierName + " — Washwell Laundry",
            "line_items[0][quantity]": "1",
          });

          // Line item 2: round trip delivery (residential & business only)
          if (deliveryFee > 0) {
            params.append("line_items[1][price_data][currency]", "cad");
            params.append("line_items[1][price_data][unit_amount]", String(Math.round(deliveryFee * 100)));
            params.append("line_items[1][price_data][product_data][name]", "Round Trip Delivery");
            params.append("line_items[1][quantity]", "1");
          }

          // Line item 3: service fee (residential & business only)
          if (serviceFee > 0) {
            const feeIdx = deliveryFee > 0 ? 2 : 1;
            params.append("line_items[" + feeIdx + "][price_data][currency]", "cad");
            params.append("line_items[" + feeIdx + "][price_data][unit_amount]", String(Math.round(serviceFee * 100)));
            params.append("line_items[" + feeIdx + "][price_data][product_data][name]", "Service Fee");
            params.append("line_items[" + feeIdx + "][quantity]", "1");
          }

          // Line item 4: HST
          if (taxAmount > 0) {
            const taxIdx = 1 + (deliveryFee > 0 ? 1 : 0) + (serviceFee > 0 ? 1 : 0);
            params.append("line_items[" + taxIdx + "][price_data][currency]", "cad");
            params.append("line_items[" + taxIdx + "][price_data][unit_amount]", String(Math.round(taxAmount * 100)));
            params.append("line_items[" + taxIdx + "][price_data][product_data][name]", "HST (13%)");
            params.append("line_items[" + taxIdx + "][quantity]", "1");
          }

          const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
            method: "POST",
            headers: {
              "Authorization": "Basic " + Buffer.from(process.env.STRIPE_SECRET_KEY + ":").toString("base64"),
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: params.toString(),
          });
          const s = await r.json();
          if (r.ok) checkoutUrl = s.url;
          else console.error("Stripe error:", s);
        } catch (e) { console.error("Stripe:", e.message); }
      }

      await sql`
        UPDATE laundry_orders
        SET status = 'awaiting_payment',
            total_weight_lbs = ${lbs},
            tier = ${tierName},
            total_amount = ${parseFloat(grandTotal)},
            delivery_fee = ${deliveryFee},
            balance_stripe_url = ${checkoutUrl},
            updated_at = NOW()
        WHERE id = ${orderId}
      `;

      if (o.phone && checkoutUrl) {
        await notifyCustomerPaymentRequest(o.phone, o.fn, {
          orderNumber: o.order_number,
          weightLbs: lbs,
          tier: tierName,
          total: grandTotal,
          deliveryFee,
          checkoutUrl,
        }).catch(e => console.error("payment SMS failed:", e.message));
      }

      return res.json({ success: true, tier: tierName, laundry: laundryAmount.toFixed(2), delivery: deliveryFee.toFixed(2), serviceFee: serviceFee.toFixed(2), tax: taxAmount.toFixed(2), total: grandTotal, checkoutUrl });
    }

    // === MARK READY → dispatch Uber return if payment already in ===
    if (status === "ready") {
      await sql`UPDATE laundry_orders SET status='ready', updated_at=NOW() WHERE id=${orderId}`;

      // Check if payment verified and hotel has an address
      const check = await sql`
        SELECT lo.id, lo.order_number, lo.payment_verified, lo.uber_return_id,
               lo.guest_first_name, lo.guest_last_name, lo.guest_phone, lo.guest_room_number,
               h.name AS hn, h.address AS ha
        FROM laundry_orders lo
        LEFT JOIN hotels h ON lo.hotel_id = h.id
        WHERE lo.id = ${orderId}
      `;
      const o = check.rows[0];

      if (o?.payment_verified && !o.uber_return_id && o.ha && process.env.UBER_CLIENT_ID) {
        try {
          const uberOrder = {
            id: o.id,
            order_number: o.order_number,
            guest_name: ((o.guest_first_name || "") + " " + (o.guest_last_name || "")).trim(),
            phone: o.guest_phone,
            room: o.guest_room_number,
            hotel_name: o.hn,
            hotel_address: o.ha,
          };
          const uberRes = await dispatchUber(uberOrder, { direction: "return" });
          await sql`
            UPDATE laundry_orders
            SET uber_return_id = ${uberRes.id}, status = 'out_for_delivery', updated_at = NOW()
            WHERE id = ${orderId}
          `;
          console.log("Uber return dispatched on ready:", uberRes.id);
          return res.json({ success: true, status: "out_for_delivery", uberDispatched: true });
        } catch (e) {
          console.error("Uber return dispatch failed:", e.message);
          // Non-fatal — order stays 'ready', tech can dispatch manually
        }
      }

      return res.json({ success: true, status: "ready" });
    }

    // === All other status updates ===
    await sql`UPDATE laundry_orders SET status=${status}, updated_at=NOW() WHERE id=${orderId}`;
    res.json({ success: true, status });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
}
