// Uber Direct API — both legs: pickup (hotel→Washwell) and return (Washwell→hotel)
const UBER_API_BASE = "https://api.uber.com/v1/customers";
const CUSTOMER_ID   = process.env.UBER_DIRECT_CUSTOMER_ID || process.env.UBER_CUSTOMER_ID || "068d4564-9f41-46c9-839a-ecf385f6fa17";

// Washwell address — string for Uber's `address` field, object for `detailed_address`
const WASHWELL = {
  name: "Washwell Laundry Co.",
  address: "222 The Esplanade, Unit 7, Toronto, ON M5A 4M8",
  detailed_address: { street_address: ["222 The Esplanade", "Unit 7"], city: "Toronto", state: "ON", zip_code: "M5A 4M8", country: "CA" },
  phone_number: "+14165550100",
};

let _tok = null, _exp = 0;
export async function getUberToken() {
  if (_tok && Date.now() < _exp - 30000) return _tok;
  const clientId = process.env.UBER_DIRECT_CLIENT_ID || process.env.UBER_CLIENT_ID;
  const clientSecret = process.env.UBER_DIRECT_CLIENT_SECRET || process.env.UBER_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("UBER_DIRECT_CLIENT_ID / UBER_DIRECT_CLIENT_SECRET not set");
  const r = await fetch("https://auth.uber.com/oauth/v2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials", scope: "eats.deliveries" }),
  });
  if (!r.ok) throw new Error("Uber auth failed: " + r.status);
  const { access_token, expires_in } = await r.json();
  _tok = access_token; _exp = Date.now() + expires_in * 1000;
  return _tok;
}

// Build a contact object with address as string + detailed_address as object
// order.hotel_address can be a JSONB object (hotel from DB) or a plain string (residential)
function buildContact(name, hotel_address, phone, notes) {
  let addressStr;
  let detailedAddr;

  if (hotel_address && typeof hotel_address === "object") {
    // JSONB from hotels table
    const a = hotel_address;
    const street = Array.isArray(a.street_address) ? a.street_address.join(", ") : (a.street_address || "");
    addressStr = [street, a.city, a.state, a.zip_code].filter(Boolean).join(", ");
    detailedAddr = a;
  } else if (typeof hotel_address === "string") {
    // Plain string from residential/business — parse out postal code
    const postalMatch = hotel_address.match(/\b([A-Za-z]\d[A-Za-z][\s]?\d[A-Za-z]\d)\b/);
    const postalCode = postalMatch ? postalMatch[1].toUpperCase().replace(/(.{3})(.{3})/, "$1 $2") : "";
    const withoutPostal = hotel_address.replace(postalMatch ? postalMatch[0] : "", "").replace(/,?\s*$/, "").trim();
    const parts = withoutPostal.split(",").map(s => s.trim()).filter(Boolean);
    const street = parts[0] || withoutPostal;
    addressStr = hotel_address; // use full string as-is
    detailedAddr = { street_address: [street], city: "Toronto", state: "ON", zip_code: postalCode, country: "CA" };
  } else {
    throw new Error("No address configured for this order.");
  }

  return { name, address: addressStr, detailed_address: detailedAddr, phone_number: phone || "+14165550100", notes };
}

// order: { id, order_number, guest_name, phone, room, hotel_name, hotel_address (JSONB or string) }
// direction: "pickup" = customer→Washwell, "return" = Washwell→customer
// scheduledAt: ISO string for scheduled pickups
export async function dispatchUber(order, { direction = "return", scheduledAt = null } = {}) {
  if (!process.env.UBER_DIRECT_CLIENT_ID && !process.env.UBER_CLIENT_ID) throw new Error("Uber not configured");
  const token = await getUberToken();

  const customerContact = buildContact(
    order.hotel_name || order.guest_name || "Customer",
    order.hotel_address,
    order.phone,
    order.room ? "Room " + order.room : "Order " + order.order_number,
  );

  const pu  = direction === "pickup" ? customerContact : WASHWELL;
  const dro = direction === "pickup" ? { ...WASHWELL, notes: "Order " + order.order_number } : customerContact;

  const body = {
    // Flat field format required by Uber Direct API
    pickup_name:         pu.name,
    pickup_address:      pu.address,
    pickup_phone_number: pu.phone_number,
    pickup_notes:        pu.notes || "",
    dropoff_name:         dro.name,
    dropoff_address:      dro.address,
    dropoff_phone_number: dro.phone_number,
    dropoff_notes:        dro.notes || "",
    requires_dropoff_photo: true,
    manifest: "Laundry – " + order.order_number,
    manifest_items: [{ name: "Laundry order", quantity: 1, size: "medium" }],
    external_delivery_id: "ww-" + order.id + "-" + direction + "-" + Date.now(),
    external_store_id: String(order.id),
  };

  if (scheduledAt) {
    body.pickup_ready_dt = new Date(scheduledAt).toISOString();
  }

  console.log("Uber dispatch body pickup:", pu.name, pu.address, "→ dropoff:", dro.name, dro.address);

  const r = await fetch(UBER_API_BASE + "/" + CUSTOMER_ID + "/deliveries", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const err = await r.text();
    throw new Error("Uber " + direction + " failed: " + r.status + " " + err);
  }
  return r.json();
}

export async function getDelivery(deliveryId) {
  const token = await getUberToken();
  const r = await fetch(UBER_API_BASE + "/" + CUSTOMER_ID + "/deliveries/" + deliveryId, {
    headers: { Authorization: "Bearer " + token },
  });
  if (!r.ok) throw new Error("Uber getDelivery: " + r.status);
  return r.json();
}

export async function cancelDelivery(deliveryId) {
  const token = await getUberToken();
  const r = await fetch(UBER_API_BASE + "/" + CUSTOMER_ID + "/deliveries/" + deliveryId + "/cancel", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
  });
  // 200 = cancelled, 409 = already cancelled/delivered — both are fine
  if (!r.ok && r.status !== 409) throw new Error("Uber cancel failed: " + r.status);
  return true;
}
