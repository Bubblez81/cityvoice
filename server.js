const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEOAPIFY_API_KEY;
const SUPABASE_URL = process.env.CITYVOICE_SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.CITYVOICE_SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_PATH = String(process.env.CITYVOICE_ADMIN_PATH || "").split("/").filter(Boolean).join("/");

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function adminAuthorized(req) {
  const supplied = String(req.get("x-cityvoice-admin-path") || "");
  return !!ADMIN_PATH && supplied.length === ADMIN_PATH.length && supplied === ADMIN_PATH;
}

async function directoryRequest(endpoint, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("CityVoice Directory database credentials are not configured.");
  const response = await fetch(SUPABASE_URL.replace(/\\/+$/, "") + "/rest/v1/" + endpoint, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(12000)
  });
  const body = await response.text();
  if (!response.ok) throw new Error("Directory database error " + response.status + ": " + body.slice(0, 300));
  return body ? JSON.parse(body) : null;
}

app.get("/" + ADMIN_PATH, (req, res) => {
  if (!ADMIN_PATH) return res.sendStatus(404);
  res.sendFile(path.join(__dirname, "private", "admin.html"));
});

app.get("/api/admin/businesses", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    const rows = await directoryRequest("business_directory?select=*&order=updated_at.desc");
    res.json({ businesses: rows || [] });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.post("/api/admin/businesses", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    const data = req.body || {};
    if (!String(data.name || "").trim() || !String(data.category || "").trim()) return res.status(400).json({ error: "Business name and category are required." });
    const saved = await directoryRequest("business_directory?select=*", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...data, name: String(data.name).trim(), category: String(data.category).trim(), updated_at: new Date().toISOString() }) });
    res.status(201).json({ business: saved && saved[0] });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.put("/api/admin/businesses/:id", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    const data = req.body || {};
    if (!String(data.name || "").trim() || !String(data.category || "").trim()) return res.status(400).json({ error: "Business name and category are required." });
    const saved = await directoryRequest("business_directory?id=eq." + encodeURIComponent(req.params.id) + "&select=*", { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...data, name: String(data.name).trim(), category: String(data.category).trim(), updated_at: new Date().toISOString() }) });
    res.json({ business: saved && saved[0] });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.delete("/api/admin/businesses/:id", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    await directoryRequest("business_directory?id=eq." + encodeURIComponent(req.params.id), { method: "DELETE" });
    res.json({ deleted: true });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.get("/api/health", (req, res) => {
  res.json({ status: "online", app: "CityVoice" });
});

const searchTypes = [
  { words: ["bank", "banks"], categories: ["service.financial.bank"], terms: ["bank"] },
  { words: ["atm", "cash machine", "withdraw money", "withdraw cash"], categories: ["service.financial.atm"], terms: ["atm", "cash machine"] },
  { words: ["police", "saps", "police station"], categories: ["service.police"], terms: ["police", "saps"] },
  { words: ["fire station", "fire department"], categories: ["service.fire_station"], terms: ["fire station"] },
  { words: ["hospital", "hospitals"], categories: ["healthcare.hospital"], terms: ["hospital"] },
  { words: ["clinic", "clinics", "doctor", "medical", "healthcare"], categories: ["healthcare.clinic_or_praxis"], terms: ["clinic", "doctor", "medical"] },
  { words: ["pharmacy", "pharmacies", "chemist", "medicine", "medication"], categories: ["healthcare.pharmacy"], terms: ["pharmacy", "chemist"] },
  { words: ["bread", "bakery", "buy bread"], categories: ["commercial.food_and_drink.bakery", "commercial.supermarket"], terms: ["bakery", "bread"] },
  { words: ["sweets", "candy", "chocolates", "confectionery"], categories: ["commercial.food_and_drink", "commercial.supermarket"], terms: ["sweet", "candy", "chocolate", "confectionery"] },
  { words: ["supermarket", "grocery", "groceries", "food shop"], categories: ["commercial.supermarket"], terms: ["supermarket", "grocery"] },
  { words: ["mall", "shopping centre", "shopping center"], categories: ["commercial.shopping_mall"], terms: ["mall", "shopping centre"] },
  { words: ["restaurant", "food", "takeaway", "take away"], categories: ["catering"], terms: ["restaurant", "takeaway", "fast food"] },
  { words: ["cafe", "coffee", "coffee shop"], categories: ["catering.cafe"], terms: ["cafe", "coffee"] },
  { words: ["hotel", "guest house", "accommodation", "lodge"], categories: ["accommodation"], terms: ["hotel", "guest house", "lodge"] },
  { words: ["petrol", "fuel", "petrol station", "gas station"], categories: ["service.vehicle.fuel"], terms: ["petrol", "fuel", "filling station"] },
  { words: ["mechanic", "car repair", "vehicle repair", "fix my car"], categories: ["service.vehicle.repair"], terms: ["mechanic", "motor", "auto", "car repair"] },
  { words: ["park", "garden"], categories: ["leisure.park"], terms: ["park", "garden"] },
  { words: ["school", "schools"], categories: ["education.school"], terms: ["school"] },
  { words: ["college", "university"], categories: ["education"], terms: ["college", "university"] }
];

const knownBrands = [
  ["fnb", "first national bank"], ["capitec"], ["absa"], ["standard bank"],
  ["nedbank"], ["tymebank", "tyme bank"], ["shoprite"], ["checkers"], ["spar"],
  ["pick n pay", "picknpay"], ["woolworths"], ["food lovers market"], ["boxer"],
  ["makro"], ["game"], ["pep"], ["ackermans"], ["mr price"], ["clicks"],
  ["dis chem", "dischem"], ["kfc"], ["mcdonalds", "mcdonald's"],
  ["nandos", "nando's"], ["debonairs"], ["steers"], ["pedros"],
  ["hungry lion"], ["engen"], ["shell"], ["bp"], ["totalenergies", "total energies"],
  ["astron energy"]
].map(names => ({ names }));

const broadBrandCategories = [
  "commercial", "service", "catering", "healthcare", "education",
  "accommodation", "leisure", "activity", "entertainment", "tourism"
];

function normalize(value) {
  return String(value || "").toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function containsPhrase(value, phrase) {
  const text = " " + normalize(value) + " ";
  const term = " " + normalize(phrase) + " ";
  return !!term.trim() && text.includes(term);
}

function calculateDistance(lat1, lon1, lat2, lon2) {
  const r = 6371000;
  const rad = value => value * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(metres) {
  return metres < 1000 ? Math.round(metres) + " m" : (metres / 1000).toFixed(1) + " km";
}

function validCoordinate(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

app.get("/api/places", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({ error: "Geoapify API key is missing in the hosting environment." });
    }

    const q = normalize(req.query.q);
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const mode = String(req.query.mode || "drive").toLowerCase();

    if (!q) return res.status(400).json({ error: "Enter what you are looking for." });
    if (!validCoordinate(lat, lon)) return res.status(400).json({ error: "A valid GPS location is required." });
    if (!["drive", "walk"].includes(mode)) return res.status(400).json({ error: "Choose driving or walking." });

    const requestedBrand = knownBrands.find(brand =>
      brand.names.some(name => containsPhrase(q, name))
    );
    const match = searchTypes.find(item =>
      item.words.some(word => containsPhrase(q, word))
    );
    const brandSearch = requestedBrand || (!match ? { names: [q] } : null);
    const categories = brandSearch ? broadBrandCategories.join(",") : match.categories.join(",");
    const radius = 15000; // Keep place discovery consistent in walking and driving modes; route mode still controls directions.

    const params = new URLSearchParams({
      categories,
      filter: "circle:" + lon + "," + lat + "," + radius,
      bias: "proximity:" + lon + "," + lat,
      limit: "200",
      lang: "en",
      apiKey: API_KEY
    });

    const response = await fetch("https://api.geoapify.com/v2/places?" + params.toString(), {
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();

    if (!response.ok) {
      console.error("Geoapify places error:", response.status, data);
      return res.status(502).json({ error: "The nearby search provider could not complete the search. Please try again." });
    }

    const results = (data.features || []).map(place => {
      const p = place.properties || {};
      const coords = place.geometry && place.geometry.coordinates || [];
      const placeLon = Number(coords[0]);
      const placeLat = Number(coords[1]);
      if (!validCoordinate(placeLat, placeLon)) return null;

      const name = p.name || p.address_line1 || "";
      const categoriesFound = Array.isArray(p.categories) ? p.categories : [];
      let relevant;

      if (brandSearch) {
        relevant = brandSearch.names.some(term =>
          containsPhrase(name, term) ||
          containsPhrase(p.brand, term) ||
          containsPhrase(p.operator, term)
        );
      } else {
        const categoryMatches = categoriesFound.some(category =>
          match.categories.some(target => category === target || category.startsWith(target + "."))
        );
        const nameMatches = match.terms.some(term => containsPhrase(name, term));
        relevant = categoryMatches || nameMatches;
      }

      if (!relevant) return null;

      const distance = calculateDistance(lat, lon, placeLat, placeLon);
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [placeLon, placeLat] },
        properties: {
          ...p,
          name: name || "Unnamed place",
          distance_meters: Math.round(distance),
          distance_text: formatDistance(distance)
        }
      };
    }).filter(Boolean).sort((a, b) =>
      a.properties.distance_meters - b.properties.distance_meters
    );

    let manualResults = [];
    if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const rows = await directoryRequest("business_directory?is_published=eq.true&select=*");
        manualResults = (rows || []).filter(row => {
          if (brandSearch) return brandSearch.names.some(term => containsPhrase(row.name, term) || containsPhrase(row.brand, term));
          const haystack = [row.name, row.category, row.description].join(" ");
          return match.categories.some(category => containsPhrase(row.category, category.split(".").pop().replace(/_/g, " "))) || match.terms.some(term => containsPhrase(haystack, term));
        }).filter(row => validCoordinate(Number(row.latitude), Number(row.longitude))).map(row => {
          const distance = calculateDistance(lat, lon, Number(row.latitude), Number(row.longitude));
          return { type: "Feature", geometry: { type: "Point", coordinates: [Number(row.longitude), Number(row.latitude)] }, properties: { name: row.name, brand: row.brand, categories: [row.category], formatted: [row.address, row.city, row.province].filter(Boolean).join(", "), address_line1: row.address || "", phone: row.phone || "", website: row.website || "", logo: row.logo_url || "", image: row.image_url || "", description: row.description || "", distance_meters: Math.round(distance), distance_text: formatDistance(distance), source: "CityVoice Directory", directory_id: row.id } };
        });
      } catch (directoryError) { console.error("CityVoice Directory search unavailable:", directoryError.message); }
    }
    const combinedResults = [...results, ...manualResults].sort((a, b) => a.properties.distance_meters - b.properties.distance_meters);
    res.json({ app: "CityVoice", mode, search: q, total: combinedResults.length, features: combinedResults.slice(0, 3) });
  } catch (error) {
    console.error("Place search error:", error);
    res.status(500).json({ error: "Could not complete the nearby search. Check your connection and try again." });
  }
});

app.post("/api/route", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({ error: "Geoapify API key is missing in the hosting environment." });
    }

    const origin = req.body && req.body.origin;
    const destination = req.body && req.body.destination;
    const mode = String(req.body && req.body.mode || "drive").toLowerCase();

    if (!origin || !destination ||
        !validCoordinate(Number(origin.lat), Number(origin.lon)) ||
        !validCoordinate(Number(destination.lat), Number(destination.lon))) {
      return res.status(400).json({ error: "A valid starting point and destination are required." });
    }

    if (!["drive", "walk"].includes(mode)) {
      return res.status(400).json({ error: "Route mode must be drive or walk." });
    }

    const params = new URLSearchParams({
      waypoints: Number(origin.lat) + "," + Number(origin.lon) + "|" +
        Number(destination.lat) + "," + Number(destination.lon),
      mode,
      format: "json",
      details: "instruction_details",
      lang: "en",
      units: "metric",
      apiKey: API_KEY
    });

    const response = await fetch("https://api.geoapify.com/v1/routing?" + params.toString(), {
      signal: AbortSignal.timeout(20000)
    });
    const data = await response.json();

    if (!response.ok) {
      console.error("Geoapify routing error:", response.status, data);
      return res.status(502).json({ error: "A route could not be calculated. Try another travel mode or destination." });
    }

    const route = data.results && data.results[0];
    if (!route) return res.status(404).json({ error: "No route was found for this destination." });

    const legs = (route.legs || []).map(leg => ({
      distance: leg.distance,
      time: leg.time,
      steps: (leg.steps || []).map(step => ({
        instruction: typeof step.instruction === "string"
          ? step.instruction
          : (step.instruction && step.instruction.text) ||
            step.text || step.transition_instruction || "Continue along the route",
        distance: step.distance || 0,
        time: step.time || 0,
        type: step.type || (step.instruction && step.instruction.type) || "Continue"
      }))
    }));

    res.json({
      mode,
      distance: route.distance || 0,
      time: route.time || 0,
      distance_units: route.distance_units || "meters",
      time_units: route.time_units || "seconds",
      legs,
      geometry: route.geometry || null
    });
  } catch (error) {
    console.error("Route error:", error);
    res.status(500).json({ error: "Could not calculate directions. Please try again." });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("CityVoice server running on port " + PORT);
});
