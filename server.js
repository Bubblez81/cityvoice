const express = require("express");
const path = require("path");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEOAPIFY_API_KEY;
const DATABASE_URL = process.env.DATABASE_URL;
const directoryPool = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 }) : null;
const ADMIN_PATH = String(process.env.CITYVOICE_ADMIN_PATH || "").split("/").filter(Boolean).join("/");

app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public")));

function adminAuthorized(req) {
  const supplied = String(req.get("x-cityvoice-admin-path") || "");
  return !!ADMIN_PATH && supplied.length === ADMIN_PATH.length && supplied === ADMIN_PATH;
}

const directoryFields = ["name","category","brand","description","address","province","municipality_type","municipality","settlement_type","city","area_type","area","latitude","longitude","phone","website","logo_url","image_url","is_published"];
async function ensureDirectoryTable() {
  if (!directoryPool) return;
  await directoryPool.query(`CREATE TABLE IF NOT EXISTS business_directory (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    brand TEXT,
    description TEXT,
    address TEXT,
    city TEXT,
    province TEXT,
    municipality_type TEXT,
    municipality TEXT,
    settlement_type TEXT,
    area_type TEXT,
    area TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    phone TEXT,
    website TEXT,
    logo_url TEXT,
    image_url TEXT,
    opening_hours JSONB,
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await directoryPool.query("ALTER TABLE business_directory ADD COLUMN IF NOT EXISTS municipality_type TEXT, ADD COLUMN IF NOT EXISTS municipality TEXT, ADD COLUMN IF NOT EXISTS settlement_type TEXT, ADD COLUMN IF NOT EXISTS area_type TEXT, ADD COLUMN IF NOT EXISTS area TEXT, ADD COLUMN IF NOT EXISTS logo_data BYTEA, ADD COLUMN IF NOT EXISTS logo_mime TEXT, ADD COLUMN IF NOT EXISTS image_data BYTEA, ADD COLUMN IF NOT EXISTS image_mime TEXT");
  await directoryPool.query("CREATE INDEX IF NOT EXISTS business_directory_published_idx ON business_directory (is_published)");
  await directoryPool.query("CREATE INDEX IF NOT EXISTS business_directory_name_idx ON business_directory (name)");
}
function directoryReady() {
  if (!directoryPool) throw new Error("Neon database is not configured. Check DATABASE_URL in Render.");
}

app.get("/" + ADMIN_PATH, (req, res) => {
  if (!ADMIN_PATH) return res.sendStatus(404);
  res.sendFile(path.join(__dirname, "private", "admin.html"));
});

app.get("/api/admin/businesses", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    directoryReady();
    const result = await directoryPool.query("SELECT id, name, category, brand, description, address, city, province, municipality_type, municipality, settlement_type, area_type, area, latitude, longitude, phone, website, logo_url, image_url, is_published, created_at, updated_at FROM business_directory ORDER BY updated_at DESC");
    res.json({ businesses: result.rows });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.post("/api/admin/businesses", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    const data = req.body || {};
    if (!String(data.name || "").trim() || !String(data.category || "").trim()) return res.status(400).json({ error: "Business name and category are required." });
    directoryReady();
    const values = directoryFields.map(field => field === "name" ? String(data.name).trim() : field === "category" ? String(data.category).trim() : field === "is_published" ? !!data.is_published : data[field] ?? null);
    const columns = directoryFields.join(", ");
    const placeholders = values.map((_, index) => "$" + (index + 1)).join(", ");
    const saved = await directoryPool.query("INSERT INTO business_directory (" + columns + ") VALUES (" + placeholders + ") RETURNING *", values);
    res.status(201).json({ business: saved.rows[0] });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.put("/api/admin/businesses/:id", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    const data = req.body || {};
    if (!String(data.name || "").trim() || !String(data.category || "").trim()) return res.status(400).json({ error: "Business name and category are required." });
    directoryReady();
    const fields = directoryFields.filter(field => Object.prototype.hasOwnProperty.call(data, field));
    if (!fields.length) return res.status(400).json({ error: "No business fields supplied." });
    const values = fields.map(field => field === "name" ? String(data.name).trim() : field === "category" ? String(data.category).trim() : field === "is_published" ? !!data.is_published : data[field] ?? null);
    const assignments = fields.map((field, index) => field + " = $" + (index + 1));
    values.push(req.params.id);
    const saved = await directoryPool.query("UPDATE business_directory SET " + assignments.join(", ") + ", updated_at = NOW() WHERE id = $" + values.length + " RETURNING *", values);
    res.json({ business: saved.rows[0] || null });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.put("/api/admin/businesses/:id/media", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    directoryReady();
    const type = req.body && req.body.type;
    const dataUrl = String(req.body && req.body.data || "");
    const match = dataUrl.match(new RegExp("^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$"));
    if (!["logo", "photo"].includes(type) || !match) return res.status(400).json({ error: "Choose a PNG, JPG/JPEG or WEBP image." });
    const buffer = Buffer.from(match[2], "base64");
    if (!buffer.length || buffer.length > 5 * 1024 * 1024) return res.status(400).json({ error: "Each image must be 5 MB or smaller." });
    const column = type === "logo" ? "logo" : "image";
    const saved = await directoryPool.query("UPDATE business_directory SET " + column + "_data = $1, " + column + "_mime = $2, updated_at = NOW() WHERE id = $3 RETURNING id", [buffer, "image/" + match[1], req.params.id]);
    if (!saved.rowCount) return res.status(404).json({ error: "Business not found." });
    res.json({ uploaded: true, type });
  } catch (error) { res.status(503).json({ error: error.message }); }
});

app.get("/api/businesses/:id/media/:type", async (req, res) => {
  try {
    directoryReady();
    const column = req.params.type === "logo" ? "logo" : req.params.type === "photo" ? "image" : null;
    if (!column) return res.sendStatus(404);
    const result = await directoryPool.query("SELECT " + column + "_data AS data, " + column + "_mime AS mime FROM business_directory WHERE id = $1 AND is_published = TRUE", [req.params.id]);
    if (!result.rowCount || !result.rows[0].data) return res.sendStatus(404);
    res.set("Content-Type", result.rows[0].mime || "image/jpeg");
    res.set("Cache-Control", "public, max-age=3600");
    res.send(result.rows[0].data);
  } catch (error) { res.status(503).end(); }
});

app.delete("/api/admin/businesses/:id", async (req, res) => {
  if (!adminAuthorized(req)) return res.sendStatus(404);
  try {
    directoryReady();
    await directoryPool.query("DELETE FROM business_directory WHERE id = $1", [req.params.id]);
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
  { words: ["spaza", "spaza shop", "spaza shops"], categories: [], terms: [], exactDirectoryCategory: "spaza shop" },
  { words: ["shop", "shops", "tuck shop", "convenience store"], categories: ["commercial.supermarket", "commercial.convenience", "commercial.food_and_drink"], terms: ["shop", "tuck shop", "convenience store"] },
  { words: ["supermarket", "grocery", "groceries", "food shop"], categories: ["commercial.supermarket"], terms: ["supermarket", "grocery"] },
  { words: ["mall", "shopping centre", "shopping center"], categories: ["commercial.shopping_mall"], terms: ["mall", "shopping centre"] },
  { words: ["restaurant", "food", "takeaway", "take away"], categories: ["catering"], terms: ["restaurant", "takeaway", "fast food"] },
  { words: ["bar", "bars", "pub", "pubs", "tavern", "taverns", "tarven", "tarvens", "nightclub", "nightclubs", "nightlife", "night life", "beer", "beers", "bier", "biere", "ibhiya", "iibhiya", "ibhia", "drink", "drinks", "have a beer", "get a beer", "grab a beer", "have a drink", "liquor", "liquor store", "bottle store", "bottle shop", "beer shop", "alcohol shop", "buy beer", "sell beer"], categories: ["catering.bar", "catering.pub", "catering.nightclub", "catering.biergarten", "commercial.alcohol"], terms: ["bar", "pub", "tavern", "tarven", "nightclub", "nightlife", "night life", "beer", "bier", "ibhiya", "liquor", "bottle store", "bottle shop", "beer shop", "alcohol shop"] },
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

function normalizeSearchIntent(value) {
  let query = normalize(value);

  // South African multilingual and code-switched search phrases.
  // Convert common expressions to the same canonical intent used by typed search.
  const phraseRules = [
    [/\b(?:ndifuna|ndicela)\s+(?:i\s+)?(?:ibhiya|beer|bier)\b/g, "beer"],
    [/\b(?:masiyeni|masiye|siye)\s+e?tavern\b/g, "tavern"],
    [/\b(?:ndifuna|ndicela)\s+(?:i\s+)?(?:tavern|tarven|bar|pub)\b/g, "tavern"],
    [/\b(?:ek soek|ek wil)\s+(?:n\s+)?(?:bier|beer|drankie)\b/g, "beer"],
    [/\b(?:ek soek|ek wil na)\s+(?:n\s+)?(?:kroeg|taverne|bar|pub)\b/g, "bar"],
    [/\b(?:ndifuna|ndicela)\s+(?:i\s+)?hotel\b/g, "hotel"],
    [/\b(?:ek soek|ek benodig)\s+(?:n\s+)?hotel\b/g, "hotel"],
    [/\bndifuna\s+ukutya\b/g, "food"],
    [/\b(?:ek soek kos|ek wil kos he|ek wil eet|waar kan ek eet)\b/g, "food"],
    [/\bndifuna\s+(?:i\s+)?petroli\b/g, "petrol"],
    [/\b(?:ek soek petrol|ek soek brandstof)\b/g, "petrol"],
    [/\bndifuna\s+imali\b/g, "bank"],
    [/\b(?:ek soek geld|waar kan ek geld trek)\b/g, "bank"]
  ];

  for (const [pattern, intent] of phraseRules) query = query.replace(pattern, intent);

  // Single-word vocabulary helps when people use short queries or mix languages.
  const wordAliases = [
    [/\bbier\b/g, "beer"],
    [/\bibhiya\b/g, "beer"],
    [/\bkroeg\b/g, "bar"],
    [/\btaverne\b/g, "tavern"],
    [/\bukutya\b/g, "food"],
    [/\bkos\b/g, "food"],
    [/\bverblyf\b/g, "accommodation"],
    [/\bpetroli\b/g, "petrol"],
    [/\bbrandstof\b/g, "fuel"],
    [/\bimali\b/g, "bank"]
  ];
  for (const [pattern, intent] of wordAliases) query = query.replace(pattern, intent);

  // Beer requests in any supported language mean the user wants a nearby
  // place to drink: bars, pubs and taverns. Use one canonical search intent.
  if (/\b(?:beer|beers|bier|biere|ibhiya|iibhiya|ibhia)\b/.test(query)) {
    return "bar";
  }

  return normalize(query);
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
    const originalQuery = String(req.query.q || "").trim();
    const q = normalizeSearchIntent(originalQuery);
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
    const categories = brandSearch ? broadBrandCategories.join(",") : (match ? (match.exactDirectoryCategory ? "" : match.categories.join(",")) : "");
    // CityVoice search is strictly limited to a 20 km radius from the user's GPS position.
    const radius = 20000;
    let results = [];

    // Start the local directory lookup immediately so it runs while the
    // external places provider is responding, rather than waiting in sequence.
    const directoryRowsPromise = directoryPool
      ? directoryPool.query("SELECT * FROM business_directory WHERE is_published = TRUE")
          .catch(directoryError => {
            console.error("CityVoice Directory search unavailable:", directoryError.message);
            return { rows: [] };
          })
      : Promise.resolve({ rows: [] });

    // Third-party results are optional. A provider outage must never hide
    // businesses that the user personally added to the CityVoice Directory.
    if (API_KEY && !(match && match.exactDirectoryCategory)) {
      try {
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
        } else {
          results = (data.features || []).map(place => {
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
            if (distance > radius) return null;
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
        }
      } catch (providerError) {
        console.error("Geoapify search unavailable; continuing with CityVoice Directory:", providerError.message);
      }
    }

    let manualResults = [];
    if (directoryPool) {
      try {
        const directoryRows = await directoryRowsPromise;
        manualResults = directoryRows.rows.filter(row => {
          if (match && match.exactDirectoryCategory) {
            return normalize(row.category) === match.exactDirectoryCategory;
          }
          if (brandSearch) {
            return brandSearch.names.some(term =>
              containsPhrase(row.name, term) || containsPhrase(row.brand, term)
            );
          }
          const haystack = [row.name, row.category, row.description].join(" ");
          const categoryText = normalize(row.category);
          const categoryWords = categoryText.split(" ");
          const manualCategoryMatch = [...match.words, ...match.terms].some(term => {
            const normalizedTerm = normalize(term);
            return categoryWords.some(word =>
              word === normalizedTerm || word === normalizedTerm + "s" || normalizedTerm === word + "s"
            ) || containsPhrase(categoryText, normalizedTerm);
          }) || match.categories.some(category =>
            containsPhrase(categoryText, category.split(".").pop().replace(/_/g, " "))
          );
          // Treat common South African bar-category labels as one searchable
          // category family, even when the saved category uses a different synonym.
          const barCategoryWords = ["bar", "bars", "pub", "pubs", "tavern", "taverns", "tarven", "tarvens", "nightlife", "night life", "nightclub", "nightclubs", "beer", "bier", "ibhiya"];
          const isBarSearch = match.words.some(word => barCategoryWords.includes(word)) ||
            match.terms.some(term => barCategoryWords.includes(term));
          const isBarOrNightlifeCategory = barCategoryWords.some(term =>
            containsPhrase(categoryText, term)
          );
          const isShopSearch = ["shop", "shops", "tuck shop", "convenience store"].some(term =>
            match.words.includes(term) || match.terms.includes(term)
          );
          const isShopCategory = categoryText !== "spaza shop" && ["shop", "tuck shop", "convenience store"].some(term =>
            containsPhrase(categoryText, term)
          );
          return manualCategoryMatch ||
            (isBarSearch && isBarOrNightlifeCategory) ||
            (isShopSearch && isShopCategory) ||
            match.terms.some(term => containsPhrase(haystack, term));
        }).filter(row =>
          validCoordinate(Number(row.latitude), Number(row.longitude))
        ).map(row => {
          const distance = calculateDistance(lat, lon, Number(row.latitude), Number(row.longitude));
          if (distance > radius) return null;
          return {
            type: "Feature",
            geometry: { type: "Point", coordinates: [Number(row.longitude), Number(row.latitude)] },
            properties: {
              name: row.name,
              brand: row.brand,
              categories: [row.category],
              formatted: [row.address, row.area, row.city, row.municipality, row.province].filter(Boolean).join(", "),
              municipality: row.municipality || "",
              municipality_type: row.municipality_type || "",
              settlement_type: row.settlement_type || "",
              settlement: row.city || "",
              area: row.area || "",
              area_type: row.area_type || "",
              address_line1: row.address || "",
              phone: row.phone || "",
              website: row.website || "",
              logo: row.logo_data ? ("/api/businesses/" + row.id + "/media/logo") : (row.logo_url || ""),
              image: row.image_data ? ("/api/businesses/" + row.id + "/media/photo") : (row.image_url || ""),
              description: row.description || "",
              distance_meters: Math.round(distance),
              distance_text: formatDistance(distance),
              source: "CityVoice Directory",
              directory_id: row.id
            }
          };
        }).filter(Boolean);
      } catch (directoryError) {
        console.error("CityVoice Directory search unavailable:", directoryError.message);
      }
    }

    const combinedResults = [...manualResults, ...results].sort((a, b) =>
      a.properties.distance_meters - b.properties.distance_meters
    );
    res.json({
      app: "CityVoice",
      mode,
      search: q,
      total: combinedResults.length,
      features: combinedResults.slice(0, 10)
    });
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
      // Keep the provider's explanation in the server logs and pass a safe,
      // useful reason back to the app instead of hiding every routing failure.
      console.error("Geoapify routing error:", response.status, data);
      const providerMessage = String(data && (data.message || data.error) || "").trim();
      return res.status(502).json({
        error: providerMessage
          ? "The routing service returned an error (" + response.status + "): " + providerMessage
          : "The routing service returned an error (" + response.status + ")."
      });
    }

    // Geoapify normally returns { results: [...] } for format=json.
    // Accept the equivalent GeoJSON FeatureCollection shape as well, so a
    // response-format change cannot silently turn a valid route into a 404.
    const geoFeature = data && Array.isArray(data.features) ? data.features[0] : null;
    const route = (data && Array.isArray(data.results) && data.results[0]) ||
      (geoFeature ? { ...(geoFeature.properties || {}), geometry: geoFeature.geometry } : null);
    if (!route) {
      console.error("Geoapify routing returned no route object:", data);
      return res.status(404).json({ error: "The routing service did not return a route for these coordinates. Try another destination." });
    }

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
    const message = error && error.name === "TimeoutError"
      ? "The routing service took too long to respond. Please try again."
      : (error && error.message === "fetch failed"
        ? "The server could not connect to the routing service. Please try again."
        : "Could not calculate directions. " + String(error && error.message || "Please try again."));
    res.status(500).json({ error: message });
  }
});

ensureDirectoryTable().then(() => {
  app.listen(PORT, "0.0.0.0", () => console.log("CityVoice server running on port " + PORT));
}).catch(error => {
  console.error("CityVoice Directory database initialization failed:", error.message);
  app.listen(PORT, "0.0.0.0", () => console.log("CityVoice server running without directory database on port " + PORT));
});
