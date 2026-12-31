
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEOAPIFY_API_KEY;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    app: "CityVoice"
  });
});

// Supported search categories
const searchTypes = [
  {
    words: ["bank", "banks"],
    categories: ["service.financial.bank"],
    terms: ["bank"]
  },
  {
    words: ["atm", "cash machine", "withdraw money", "withdraw cash"],
    categories: ["service.financial.atm"],
    terms: ["atm", "cash machine"]
  },
  {
    words: ["police", "saps", "police station"],
    categories: ["service.police"],
    terms: ["police", "saps"]
  },
  {
    words: ["fire station", "fire department"],
    categories: ["service.fire_station"],
    terms: ["fire station"]
  },
  {
    words: ["hospital", "hospitals"],
    categories: ["healthcare.hospital"],
    terms: ["hospital"]
  },
  {
    words: ["clinic", "clinics", "doctor", "medical", "healthcare"],
    categories: ["healthcare.clinic_or_praxis"],
    terms: ["clinic", "doctor", "medical"]
  },
  {
    words: ["pharmacy", "pharmacies", "chemist", "medicine", "medication"],
    categories: ["healthcare.pharmacy"],
    terms: ["pharmacy", "chemist"]
  },
  {
    words: ["bread", "bakery", "buy bread"],
    categories: [
      "commercial.food_and_drink.bakery",
      "commercial.supermarket"
    ],
    terms: ["bakery", "bread", "supermarket"]
  },
  {
    words: ["sweets", "candy", "chocolates", "confectionery"],
    categories: [
      "commercial.food_and_drink",
      "commercial.supermarket"
    ],
    terms: ["sweet", "candy", "chocolate", "confectionery"]
  },
  {
    words: ["supermarket", "grocery", "groceries", "food shop"],
    categories: ["commercial.supermarket"],
    terms: ["supermarket", "grocery"]
  },
  {
    words: ["mall", "shopping centre", "shopping center"],
    categories: ["commercial.shopping_mall"],
    terms: ["mall", "shopping centre"]
  },
  {
    words: ["restaurant", "food", "takeaway", "take away"],
    categories: ["catering"],
    terms: ["restaurant", "takeaway", "fast food"]
  },
  {
    words: ["cafe", "coffee", "coffee shop"],
    categories: ["catering.cafe"],
    terms: ["cafe", "coffee"]
  },
  {
    words: ["hotel", "guest house", "accommodation", "lodge"],
    categories: ["accommodation"],
    terms: ["hotel", "guest house", "lodge"]
  },
  {
    words: ["petrol", "fuel", "petrol station", "gas station"],
    categories: ["service.vehicle.fuel"],
    terms: ["petrol", "fuel", "filling station"]
  },
  {
    words: ["mechanic", "car repair", "vehicle repair", "fix my car"],
    categories: ["service.vehicle.repair"],
    terms: ["mechanic", "motor", "auto", "car repair"]
  },
  {
    words: ["park", "garden"],
    categories: ["leisure.park"],
    terms: ["park", "garden"]
  },
  {
    words: ["school", "schools"],
    categories: ["education.school"],
    terms: ["school"]
  },
  {
    words: ["college", "university"],
    categories: ["education"],
    terms: ["college", "university"]
  }
];

// Known brands.
// These searches must return the requested brand,
// not competing businesses.
const knownBrands = [
  { names: ["fnb", "first national bank"] },
  { names: ["capitec"] },
  { names: ["absa"] },
  { names: ["standard bank"] },
  { names: ["nedbank"] },
  { names: ["tymebank", "tyme bank"] },
  { names: ["shoprite"] },
  { names: ["checkers"] },
  { names: ["spar"] },
  { names: ["pick n pay", "picknpay"] },
  { names: ["woolworths"] },
  { names: ["food lovers market"] },
  { names: ["boxer"] },
  { names: ["makro"] },
  { names: ["game"] },
  { names: ["pep"] },
  { names: ["ackermans"] },
  { names: ["mr price"] },
  { names: ["clicks"] },
  { names: ["dis chem", "dischem"] },
  { names: ["kfc"] },
  { names: ["mcdonalds", "mcdonald's"] },
  { names: ["nandos", "nando's"] },
  { names: ["debonairs"] },
  { names: ["steers"] },
  { names: ["pedros"] },
  { names: ["hungry lion"] },
  { names: ["engen"] },
  { names: ["shell"] },
  { names: ["bp"] },
  { names: ["totalenergies", "total energies"] },
  { names: ["astron energy"] }
];

// Categories used when searching for a brand
// not already assigned to a specific category.
const broadBrandCategories = [
  "commercial",
  "service",
  "catering",
  "healthcare",
  "education",
  "accommodation",
  "leisure",
  "activity",
  "entertainment",
  "tourism"
];

// Standardise text for accurate comparisons.
function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

// Check whether a name contains a complete search phrase.
function containsPhrase(value, phrase) {
  const text = ` ${normalize(value)} `;
  const term = ` ${normalize(phrase)} `;

  return text.includes(term);
}

// Distance calculation using GPS coordinates.
function calculateDistance(lat1, lon1, lat2, lon2) {
  const earthRadius = 6371000;
  const toRadians = value => value * Math.PI / 180;

  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
    Math.cos(toRadians(lat2)) *
    Math.sin(dLon / 2) ** 2;

  return earthRadius * 2 * Math.atan2(
    Math.sqrt(a),
    Math.sqrt(1 - a)
  );
}

// Convert distance into readable text.
function formatDistance(metres) {
  if (metres < 1000) {
    return `${Math.round(metres)} metres`;
  }

  return `${(metres / 1000).toFixed(1)} km`;
}

// Find nearby places.
app.get("/api/places", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "Geoapify API key is missing. Check your server environment."
      });
    }

    const q = normalize(req.query.q);

    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);

    const mode = String(
      req.query.mode || "driving"
    ).toLowerCase();

    if (!q) {
      return res.status(400).json({
        error: "Enter what you are looking for."
      });
    }

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      return res.status(400).json({
        error: "A valid GPS location is required."
      });
    }

    if (!["driving", "walking"].includes(mode)) {
      return res.status(400).json({
        error: "Mode must be driving or walking."
      });
    }

    // Recognise known brands.
    const requestedBrand = knownBrands.find(brand =>
      brand.names.some(name => containsPhrase(q, name))
    );

    // Recognise general categories.
    const match = searchTypes.find(item =>
      item.words.some(word => containsPhrase(q, word))
    );

    // If the search is neither a known brand nor a category,
    // treat it as a brand/business name search.
    const genericBrand = !requestedBrand && !match
      ? {
          names: [q]
        }
      : null;

    const brandSearch = requestedBrand || genericBrand;

    // Select the correct Geoapify categories.
    let categories;

    if (brandSearch) {
      categories = broadBrandCategories.join(",");
    } else if (match) {
      categories = match.categories.join(",");
    } else {
      return res.status(400).json({
        error: "Please specify a business or place to search for."
      });
    }

    // Search radius.
    const radius = mode === "walking" ? 3000 : 10000;

    const params = new URLSearchParams({
      categories,
      filter: `circle:${lon},${lat},${radius}`,
      bias: `proximity:${lon},${lat}`,
      limit: "200",
      lang: "en",
      apiKey: API_KEY
    });

    // Contact Geoapify.
    const response = await fetch(
      `https://api.geoapify.com/v2/places?${params}`,
      {
        signal: AbortSignal.timeout(20000)
      }
    );

    const data = await response.json();

    // Report provider errors clearly.
    if (!response.ok) {
      console.error(
        "Geoapify error:",
        response.status,
        data
      );

      return res.status(response.status).json({
        error: "Nearby search failed.",
        details: data.message || "Geoapify returned an error."
      });
    }

    // Filter and calculate distances.
    const results = (data.features || [])
      .map(place => {
        const properties = place.properties || {};

        const placeName = normalize(properties.name);
        const address = normalize(properties.formatted);

        const placeBrand = normalize(properties.brand);
        const placeOperator = normalize(properties.operator);

        const placeCategories = properties.categories || [];

        const coordinates =
          place.geometry?.coordinates || [];

        const placeLon = Number(coordinates[0]);
        const placeLat = Number(coordinates[1]);

        if (
          !Number.isFinite(placeLat) ||
          !Number.isFinite(placeLon)
        ) {
          return null;
        }

        let relevant = false;

        if (brandSearch) {
          // Brand searches must match the actual brand,
          // business name or operator.
          relevant = brandSearch.names.some(term =>
            containsPhrase(placeName, term) ||
            containsPhrase(placeBrand, term) ||
            containsPhrase(placeOperator, term)
          );
        } else {
          // Category searches must match the requested
          // category or a relevant business name.
          const categoryMatches = placeCategories.some(category =>
            match.categories.some(target =>
              category === target ||
              category.startsWith(target + ".")
            )
          );

          const nameMatches = match.terms.some(term =>
            containsPhrase(placeName, term)
          );

          relevant = categoryMatches || nameMatches;
        }

        if (!relevant) {
          return null;
        }

        const distance = calculateDistance(
          lat,
          lon,
          placeLat,
          placeLon
        );

        return {
          ...place,
          properties: {
            ...properties,
            distance_meters: Math.round(distance),
            distance_text: formatDistance(distance)
          }
        };
      })
      .filter(Boolean)
      .sort((a, b) =>
        a.properties.distance_meters -
        b.properties.distance_meters
      );

    // Only the three nearest relevant businesses.
    const nearestThree = results.slice(0, 3);

    return res.json({
      app: "CityVoice",
      mode,
      search: q,
      total: results.length,
      features: nearestThree
    });

  } catch (error) {
    console.error("Place search error:", error);

    return res.status(500).json({
      error: "Could not complete the nearby search.",
      details: error.message
    });
  }
});

// Start CityVoice.
app.listen(PORT, "0.0.0.0", () => {
  console.log(`CityVoice server running on port ${PORT}`);
});
