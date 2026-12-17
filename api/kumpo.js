// Fonction serverless Vercel : relais entre l'application (navigateur) et kumpo-api.
//
//   Navigateur ──HTTPS──▶ /api/kumpo/<route> (ici) ──HTTP + X-API-Key──▶ kumpo-api:8002
//
// - Le code d'accès (PIN) est vérifié ICI, côté serveur, jamais dans le navigateur.
// - La clé X-API-Key n'est jamais envoyée au navigateur.
// - Seules les routes de kumpo-api listées dans ROUTES sont relayées.
//
// Variables d'environnement Vercel (Settings → Environment Variables) :
//   KUMPO_API_KEY   clé de kumpo-api (obligatoire)
//   KUMPO_PIN       code d'accès de l'application (obligatoire, 6 chiffres ou plus conseillés)
//   KUMPO_API_URL   adresse de kumpo-api (par défaut http://209.38.68.161:8002)

import crypto from "node:crypto";

const API_URL = (process.env.KUMPO_API_URL || "http://209.38.68.161:8002").replace(/\/+$/, "");
const DUREE_SESSION_S = 12 * 3600;   // une session dure 12 h, puis il faut retaper le code
const DELAI_ECHEC_MS = 1500;         // ralentit les essais de code au hasard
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
};

const sha256 = (texte) => crypto.createHash("sha256").update(texte).digest();
const egal = (a, b) => crypto.timingSafeEqual(sha256(String(a)), sha256(String(b)));

// Secret de signature des sessions : dérivé de la clé et du PIN.
// Changer le PIN sur Vercel déconnecte donc tous les téléphones.
function secretSession() {
  return sha256(`kumpo-session:${process.env.KUMPO_API_KEY}:${process.env.KUMPO_PIN}`);
}

function signer(exp) {
  return crypto.createHmac("sha256", secretSession()).update(String(exp)).digest("base64url");
}

function creerJeton() {
  const exp = Math.floor(Date.now() / 1000) + DUREE_SESSION_S;
  return { token: `${exp}.${signer(exp)}`, exp };
}

function jetonValide(entete) {
  const m = /^Bearer (\d+)\.([A-Za-z0-9_-]+)$/.exec(entete || "");
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp < Date.now() / 1000) return false;
  return egal(m[2], signer(exp));
}

const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!process.env.KUMPO_API_KEY || !process.env.KUMPO_PIN) {
    return res.status(500).json({ detail: "Configuration Vercel incomplète (KUMPO_API_KEY / KUMPO_PIN)" });
  }

  const route = String(req.query.path || "").replace(/^\/+|\/+$/g, "");

  // --- Connexion : vérifie le code d'accès et donne un jeton de session ---
  if (route === "login") {
    if (req.method !== "POST") return res.status(405).json({ detail: "Méthode non autorisée" });
    const pin = req.body && typeof req.body.pin === "string" ? req.body.pin : "";
    if (!pin || !egal(pin, process.env.KUMPO_PIN)) {
      await attendre(DELAI_ECHEC_MS);
      return res.status(401).json({ detail: "Code d'accès incorrect" });
    }
    return res.status(200).json(creerJeton());
  }

  // --- Toutes les autres routes exigent une session valide ---
  if (!jetonValide(req.headers.authorization)) {
    return res.status(401).json({ detail: "Session expirée : retapez le code d'accès" });
  }

  const cible = ROUTES[`${req.method} ${route}`];
  if (!cible) return res.status(404).json({ detail: "Route inconnue" });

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
