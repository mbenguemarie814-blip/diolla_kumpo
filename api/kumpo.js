// Fonction serverless Vercel : relais entre l'application (navigateur) et kumpo-api.
//
//   Navigateur ──HTTPS──▶ /api/kumpo/<route> (ici) ──HTTP + X-API-Key──▶ kumpo-api:8002
//
// - La clé X-API-Key n'est jamais envoyée au navigateur.
// - Seules les routes de kumpo-api listées dans ROUTES sont relayées.
// - Code d'accès pour le DÉPLACEMENT seulement : vérifié ICI (POST login), jamais dans le
//   navigateur. Le téléphone reçoit un jeton signé valable 12 h, exigé par /move.
//   Son, lumière, micro, danse et surtout ARRÊT (/stop) fonctionnent sans code.
// - Second verrou : /move est refusé tant que KUMPO_MOVE_ACTIF ne vaut pas "oui".
//
// Variables d'environnement Vercel (Settings → Environment Variables) :
//   KUMPO_API_KEY     clé de kumpo-api (obligatoire)
//   KUMPO_API_URL     adresse de kumpo-api (par défaut http://209.38.68.161:8002)
//   KUMPO_MOVE_ACTIF  "oui" pour autoriser /move (étape 6 seulement)
//   KUMPO_PIN         code d'accès du déplacement (6 caractères au moins ; sans lui, /move est refusé)

import crypto from "node:crypto";

const API_URL = (process.env.KUMPO_API_URL || "http://209.38.68.161:8002").replace(/\/+$/, "");
const TIMEOUT_MS = 5000;
const TIMEOUT_MOVE_MS = 900;         // un ordre de déplacement en retard ne sert à rien
const DUREE_SESSION_S = 12 * 3600;   // ensuite, il faut retaper le code
const DELAI_ECHEC_MS = 1500;         // ralentit les essais de code au hasard
const PIN_MIN = 6;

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

const sha256 = (texte) => crypto.createHash("sha256").update(texte).digest();
const egal = (a, b) => crypto.timingSafeEqual(sha256(String(a)), sha256(String(b)));
const pinConfigure = () => (process.env.KUMPO_PIN || "").length >= PIN_MIN;

// Secret dérivé de la clé et du code : changer KUMPO_PIN sur Vercel annule tous les jetons.
function signer(exp) {
  const secret = sha256(`kumpo-session:${process.env.KUMPO_API_KEY}:${process.env.KUMPO_PIN}`);
  return crypto.createHmac("sha256", secret).update(String(exp)).digest("base64url");
}

function jetonValide(entete) {
  const m = /^Bearer (\d+)\.([A-Za-z0-9_-]+)$/.exec(entete || "");
  return !!m && Number(m[1]) > Date.now() / 1000 && egal(m[2], signer(m[1]));
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!process.env.KUMPO_API_KEY) {
    return res.status(500).json({ detail: "Configuration Vercel incomplète : variable KUMPO_API_KEY manquante" });
  }

  const route = String(req.query.path || "").replace(/^\/+|\/+$/g, "");
  // --- Code d'accès du déplacement : donne un jeton signé ---
  if (route === "login" && req.method === "POST") {
    if (!pinConfigure()) return res.status(403).json({ detail: "Code d'accès pas encore configuré sur Vercel (KUMPO_PIN)" });
    const pin = req.body && typeof req.body.pin === "string" ? req.body.pin : "";
    if (!pin || !egal(pin, process.env.KUMPO_PIN)) {
      await new Promise((r) => setTimeout(r, DELAI_ECHEC_MS));
      return res.status(401).json({ detail: "Code d'accès incorrect" });
    }
    const exp = Math.floor(Date.now() / 1000) + DUREE_SESSION_S;
    return res.status(200).json({ token: `${exp}.${signer(exp)}`, exp });
  }

  const cible = ROUTES[`${req.method} ${route}`];
  if (!cible) return res.status(404).json({ detail: "Route inconnue" });

  if (route === "move") {
    if (process.env.KUMPO_MOVE_ACTIF !== "oui" || !pinConfigure()) {
      return res.status(403).json({ detail: "Déplacement désactivé sur Vercel" });
    }
    if (!jetonValide(req.headers.authorization)) {
      return res.status(401).json({ detail: "Retapez le code d'accès du déplacement" });
    }
  }

  const options = {
    method: req.method,
    headers: { "X-API-Key": process.env.KUMPO_API_KEY, Accept: "application/json" },
    signal: AbortSignal.timeout(route === "move" ? TIMEOUT_MOVE_MS : TIMEOUT_MS),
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
