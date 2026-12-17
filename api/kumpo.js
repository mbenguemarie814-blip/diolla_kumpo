// Fonction serverless Vercel : relais entre l'application (navigateur) et kumpo-api.
//
//   Navigateur ──HTTPS──▶ /api/kumpo/<route> (ici) ──HTTP + X-API-Key──▶ kumpo-api:8002
//
// - La clé X-API-Key n'est jamais envoyée au navigateur.
// - Seules les routes de kumpo-api listées dans ROUTES sont relayées.
// - Pas de code d'accès : toute personne qui a l'adresse de l'application peut s'en servir.
//   Les ordres de DÉPLACEMENT sont donc refusés tant que KUMPO_MOVE_ACTIF ne vaut pas "oui".
//
// Variables d'environnement Vercel (Settings → Environment Variables) :
//   KUMPO_API_KEY     clé de kumpo-api (obligatoire)
//   KUMPO_API_URL     adresse de kumpo-api (par défaut http://209.38.68.161:8002)
//   KUMPO_MOVE_ACTIF  "oui" pour autoriser /move (étape 6 seulement)

const API_URL = (process.env.KUMPO_API_URL || "http://209.38.68.161:8002").replace(/\/+$/, "");
const TIMEOUT_MS = 5000;

// Routes autorisées : "MÉTHODE route" → chemin sur kumpo-api.
const ROUTES = {
  "GET status": "/api/status",
  "GET sons": "/api/sons",
  "GET events": "/api/events",
  "POST son": "/api/son",
  "POST lumiere": "/api/lumiere",
  "POST move": "/api/move",
  "POST stop": "/api/stop",
  "POST micro": "/api/micro",
  "POST danse": "/api/danse",
  "POST nema": "/api/nema",
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!process.env.KUMPO_API_KEY) {
    return res.status(500).json({ detail: "Configuration Vercel incomplète : variable KUMPO_API_KEY manquante" });
  }

  const route = String(req.query.path || "").replace(/^\/+|\/+$/g, "");
  const cible = ROUTES[`${req.method} ${route}`];
  if (!cible) return res.status(404).json({ detail: "Route inconnue" });

  if (route === "move" && process.env.KUMPO_MOVE_ACTIF !== "oui") {
    return res.status(403).json({ detail: "Déplacement désactivé (étape 6)" });
  }

  const options = {
    method: req.method,
    headers: { "X-API-Key": process.env.KUMPO_API_KEY, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
  if (req.method === "POST") {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(req.body ?? {});
  }

  try {
    const r = await fetch(API_URL + cible, options);
    const texte = await r.text();
    res.status(r.status).setHeader("Content-Type", "application/json");
    return res.send(texte || "{}");
  } catch (e) {
    const delai = e && (e.name === "TimeoutError" || e.name === "AbortError");
    return res.status(delai ? 504 : 502).json({
      detail: delai ? "kumpo-api ne répond pas (délai dépassé)" : "kumpo-api injoignable",
    });
  }
}
