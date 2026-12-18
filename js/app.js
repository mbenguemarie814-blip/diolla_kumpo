// Kumpo Sentinel — application de pilotage (PWA).
// Les écrans reprennent les maquettes de kumpo-app/maquettes/.
// Tous les appels passent par la fonction Vercel /api/kumpo/* (jamais directement par kumpo-api).

const VERSION = "1.9.1";

// Étape 6 du plan : une seule roue montée. Seuls le mode GLISSEMENT et avant / arrière sont
// possibles ; le déplacement demande le code d'accès, vérifié par la fonction Vercel.
const MODES_POSSIBLES = ["glisse"];
const DIRECTIONS_POSSIBLES = ["avant", "arriere"];
// Étape 5 du plan : l'écran Lumière pilote le ruban via kumpo/cmd/lumiere.
const LUMIERE_ACTIVE = true;

const PERIODE_STATUS_MS = 2000;       // écrans ordinaires
const PERIODE_STATUS_MICRO_MS = 500;  // Tableau de bord : suit le micro (la Pi mesure par tranches de 0,5 s)
const PERIODE_EVENTS_MS = 5000;
const PERIODE_MOVE_MS = 330;          // ~3 ordres par seconde, chacun valable 1 s
const STATUS_PERIME_S = 30;           // au-delà, les données de la Pi sont trop vieilles

// Titres lisibles des sons connus (sinon on dérive le titre du nom de fichier).
const TITRES = {
  "danse_masques_diola_kumpo_essamay.mp3": "Danse des masques diola — Kumpo (Essamay)",
};

const MODES = [
  { id: "glisse", label: "GLISSEMENT", nom: "Glissement", desc: "Avance lente au milieu du public, en ligne droite ou en courbe douce." },
  { id: "orbite", label: "ORBITE", nom: "Orbite", desc: "Tourne en cercle de 3 à 6 m autour du public, un côté plus vite que l’autre." },
  { id: "transe", label: "TRANSE", nom: "Transe", desc: "Rotation sur place, avec lumière et son synchronisés." },
];

// Couleurs pures pour le ruban : un canal à fond (le jaune réduit un peu le vert,
// car le vert des WS2812B domine et donnerait un jaune verdâtre).
// hex = pastille à l'écran ; led = valeur envoyée au ruban. La luminosité se règle avec le curseur.
const COULEURS = [
  { name: "Rouge", hex: "#FF0000", led: "#FF0000" },
  { name: "Vert", hex: "#00FF00", led: "#00FF00" },
  { name: "Bleu", hex: "#0040FF", led: "#0000FF" },
  { name: "Jaune", hex: "#FFD800", led: "#FFA000" },
];

const EFFETS = [
  { id: "fixe", label: "Fixe" }, { id: "resp", label: "Respiration" }, { id: "vague", label: "Vague" },
  { id: "chase", label: "Chenillard" }, { id: "rainbow", label: "Arc-en-ciel" }, { id: "son", label: "Au son" },
];

// ---------------------------------------------------------------------------
// État de l'application
// ---------------------------------------------------------------------------
const etat = {
  status: null,         // dernier /api/status (contenu de kumpo/status + age_s)
  apiOk: null,          // true / false / null (pas encore su)
  erreur: null,         // dernier message d'erreur de l'API (affiché à l'écran)
  latence: null,        // aller-retour app → Vercel → kumpo-api, en ms
  events: [],
  niveaux: [],          // historique du niveau sonore du micro (24 dernières valeurs)
  sonChoisi: null,
  volumeEnCours: false, // l'utilisatrice bouge le curseur de volume
  voixEnCours: false,   // idem pour le volume de la voix
  directAttendu: null,  // { valeur, jusqua } : état demandé, le temps que la Pi le confirme
  deplacement: { mode: "glisse", rayon: 4.5, sens: "horaire", duree: 30, vitesse: 1.0 },
  lumiere: { power: false, couleur: 0, effet: "fixe", luminosite: 60, vitesse: 50 },
  lumiereTouchee: 0,    // instant du dernier réglage fait sur le téléphone
  danseAttendue: null,  // { valeur, jusqua } : comme directAttendu, pour le mode danse
  nema: { tours: 0.25, vitesse: 30 },
};

const $ = (sel, racine = document) => racine.querySelector(sel);
const $$ = (sel, racine = document) => [...racine.querySelectorAll(sel)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const virgule = (n, d = 1) => Number(n).toFixed(d).replace(".", ",");

function titreSon(fichier) {
  if (!fichier) return "Aucun son";
  if (TITRES[fichier]) return TITRES[fichier];
  const base = fichier.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  return base.charAt(0).toUpperCase() + base.slice(1);
}

// ---------------------------------------------------------------------------
// Appels à la fonction Vercel
// ---------------------------------------------------------------------------
async function api(methode, route, corps) {
  const options = { method: methode, headers: { Accept: "application/json" }, cache: "no-store" };
  const session = route === "move" ? lireSession() : null;
  if (session) options.headers.Authorization = `Bearer ${session.token}`;
  if (corps !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(corps);
  }
  let r;
  try {
    r = await fetch(`/api/kumpo/${route}`, options);
  } catch {
    throw new Error("Pas de réseau : vérifiez la connexion du téléphone");
  }
  let data = {};
  try { data = await r.json(); } catch { /* corps vide */ }
  if (!r.ok) {
    const detail = Array.isArray(data.detail) ? "Commande refusée (contenu invalide)" : data.detail;
    const erreur = new Error(detail || `Erreur ${r.status}`);
    erreur.statut = r.status;
    throw erreur;
  }
  return data;
}

// Jeton du déplacement, donné par Vercel après vérification du code (le code n'est jamais gardé).
const CLE_SESSION = "kumpo.session";
function lireSession() {
  try {
    const s = JSON.parse(localStorage.getItem(CLE_SESSION) || "null");
    if (s && s.token && s.exp * 1000 > Date.now()) return s;
  } catch { /* session illisible */ }
  return null;
}

// Envoie une commande ; affiche l'erreur éventuelle et rafraîchit l'état peu après.
async function commande(route, corps) {
  try {
    await api("POST", route, corps);
    setTimeout(rafraichirStatus, 400);
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  }
}

let statusEnCours = false;
async function rafraichirStatus() {
  if (statusEnCours) return;          // la réponse précédente n'est pas encore arrivée
  statusEnCours = true;
  const t0 = performance.now();
  try {
    const s = await api("GET", "status");
    etat.latence = Math.round(performance.now() - t0);
    etat.apiOk = true;
    etat.erreur = null;
    etat.status = s;
    if (typeof s.mic_level === "number") {
      etat.niveaux.push(Math.max(0, Math.min(1, s.mic_level)));
      if (etat.niveaux.length > 24) etat.niveaux.shift();
    } else if (s.mic && !s.mic.ok) {
      etat.niveaux = [];
    }
  } catch (e) {
    etat.apiOk = false;
    etat.erreur = e.message;
  } finally {
    statusEnCours = false;
  }
  vueCourante?.maj?.();
}

async function rafraichirEvents() {
  try {
    const d = await api("GET", "events");
    etat.events = Array.isArray(d) ? d : (d.events || []);
    vueCourante?.majJournal?.();
  } catch { /* affiché par l'état de connexion */ }
}

function robotEnLigne() {
  const s = etat.status;
  return !!(s && s.online && (s.age_s === undefined || s.age_s < STATUS_PERIME_S));
}

// ---------------------------------------------------------------------------
// Suivi périodique (seulement quand l'application est visible)
// ---------------------------------------------------------------------------
let minuteurStatus = null;
let minuteurEvents = null;

function demarrerSuivi() {
  arreterSuivi();
  if (document.hidden) return;
  rafraichirStatus();
  minuteurStatus = setInterval(rafraichirStatus, vueCourante?.periode || PERIODE_STATUS_MS);
  if (vueCourante?.majJournal) {
    rafraichirEvents();
    minuteurEvents = setInterval(rafraichirEvents, PERIODE_EVENTS_MS);
  }
}

function arreterSuivi() {
  clearInterval(minuteurStatus);
  clearInterval(minuteurEvents);
  minuteurStatus = minuteurEvents = null;
}

document.addEventListener("visibilitychange", () => (document.hidden ? arreterSuivi() : demarrerSuivi()));

// ---------------------------------------------------------------------------
// Message temporaire
// ---------------------------------------------------------------------------
let minuteurToast = null;
function toast(message, type = "erreur") {
  const t = $("#toast");
  t.textContent = message;
  t.className = `toast ${type === "info" ? "info" : ""}`;
  t.hidden = false;
  clearTimeout(minuteurToast);
  minuteurToast = setTimeout(() => (t.hidden = true), 3500);
}

// ---------------------------------------------------------------------------
// Icônes
// ---------------------------------------------------------------------------
const ICONES = {
  glisse: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#E0A93B" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  orbite: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#E0A93B" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><path d="M19 12l2-2M19 12l-2-2"/></svg>`,
  transe: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#E0A93B" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 1-9 9"/><path d="M3 7v5h5"/><circle cx="12" cy="12" r="2"/></svg>`,
  pause: `<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>`,
  lecture: `<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>`,
  precedent: `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>`,
  stop: `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`,
  micro: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></svg>`,
  cadenas: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#F08A78" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`,
  haut: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>`,
  bas: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>`,
  gauche: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>`,
  droite: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  tourGauche: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>`,
  tourDroite: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg>`,
  danse: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#E0A93B" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 12h2l2-6 3 12 3-9 2 5 2-2h4"/></svg>`,
};

// ---------------------------------------------------------------------------
// Écran 1 — Tableau de bord
// ---------------------------------------------------------------------------
const vueAccueil = {
  periode: PERIODE_STATUS_MICRO_MS,
  html: () => `
    <div class="entete" style="align-items:flex-start">
      <div><div class="surtitre">KUMPO SENTINEL</div><h1 style="margin-top:4px">Tableau de bord</h1></div>
      <span class="pastille attente" id="pastille">Connexion…</span>
    </div>
    <a href="#/son" class="bandeau-direct" id="bandeau-direct" hidden><span class="point-direct"></span><span id="bandeau-direct-txt">MICRO EN DIRECT</span></a>
    <div class="grille-2">
      <div class="tuile">
        <span class="petit">Batterie</span>
        <span class="chiffre" id="bat">—</span>
        <div class="jauge" id="bat-jauge" hidden><div style="width:0"></div></div>
        <span class="petit" id="bat-info">2 × 12 V · mesure à venir</span>
      </div>
      <div class="tuile">
        <span class="petit">Liaison</span>
        <span class="chiffre" id="lat">—</span>
        <span class="petit">App → serveur → Pi</span>
        <span class="petit" id="lat-info">…</span>
      </div>
      <a href="#/deplacer" class="tuile">
        <span class="petit">Mode</span>
        <span class="chiffre" style="font-size:22px" id="mode">—</span>
        <span class="petit" id="mode-info">Une roue · avant / arrière</span>
      </a>
      <a href="#/son" class="tuile">
        <span class="petit">Son</span>
        <span style="font-size:15px;font-weight:600;line-height:1.3" id="son-titre">—</span>
        <span class="petit ocre" id="son-info"></span>
      </a>
    </div>
    <button class="btn-arret" id="btn-arret">ARRÊT<small>Arrêt immédiat des roues</small></button>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div class="libelle">Lancer un mode</div>
      <div class="grille-3">
        ${MODES.map((m) => `<a href="#/deplacer?mode=${m.id}" class="tuile tuile-mode">${ICONES[m.id]}<span>${m.nom}</span></a>`).join("")}
      </div>
    </div>
    <div class="tuile">
      <div style="display:flex;justify-content:space-between;font-size:13px"><span style="font-weight:600">Niveau sonore du public</span><span class="gris" id="micro-info">micro USB</span></div>
      <div class="barres" id="barres">${"<div></div>".repeat(24)}</div>
    </div>`,
  monter() {
    $("#btn-arret").addEventListener("click", async () => {
      if (await commande("stop", {})) toast("Ordre d'arrêt envoyé", "info");
    });
    this.maj();
  },
  maj() {
    const s = etat.status;
    const p = $("#pastille");
    if (etat.apiOk === false) { p.className = "pastille hors"; p.textContent = "Serveur injoignable"; }
    else if (!s) { p.className = "pastille attente"; p.textContent = "Connexion…"; }
    else if (robotEnLigne()) { p.className = "pastille"; p.textContent = "Robot en ligne"; }
    else { p.className = "pastille hors"; p.textContent = "Robot hors ligne"; }

    // Batterie : affichée seulement quand la Pi la mesurera.
    if (s && typeof s.battery_v === "number") {
      $("#bat").textContent = `${virgule(s.battery_v)} V`;
      $("#bat-info").textContent = "2 × 12 V en série";
    }

    $("#lat").textContent = etat.latence != null && etat.apiOk ? `${etat.latence} ms` : "—";
    const li = $("#lat-info");
    if (s && s.age_s !== undefined) {
      const frais = s.age_s < STATUS_PERIME_S;
      li.textContent = frais ? `Pi vue il y a ${Math.round(s.age_s)} s` : "Pas de nouvelles de la Pi";
      li.className = `petit ${frais ? "ok" : "ko"}`;
    } else {
      li.textContent = etat.apiOk === false ? (etat.erreur || "kumpo-api ne répond pas") : "…";
      li.className = `petit ${etat.apiOk === false ? "ko" : ""}`;
    }

    if (s && s.mode) {
      const m = MODES.find((x) => x.id === s.mode);
      $("#mode").textContent = m ? m.label : String(s.mode).toUpperCase();
      $("#mode-info").textContent = s.moving ? "En mouvement" : "Arrêté";
    } else if (s && s.roue) {
      $("#mode").textContent = s.moving ? "EN MARCHE" : "À L'ARRÊT";
    }

    const son = s && s.son;
    if (son) {
      $("#son-titre").textContent = son.file ? titreSon(son.file) : "Aucun son";
      const libelle = { play: "En lecture", pause: "En pause", stop: "À l'arrêt" }[son.etat] || son.etat;
      $("#son-info").textContent = `${libelle}${son.volume != null ? ` · ${son.volume} %` : ""}`;
    }

    const direct = microDirectActif();
    $("#bandeau-direct").hidden = !direct;
    if (direct && s && typeof s.volume_voix === "number") $("#bandeau-direct-txt").textContent = `MICRO EN DIRECT · voix ${s.volume_voix} %`;

    // Barres : échelle en racine carrée (proche de l'oreille) pour voir aussi les sons faibles.
    // Sous le seuil : ocre pâle ; au-dessus : ocre ; au-dessus de 75 % : rouge.
    const barres = $("#barres");
    const seuil = s && s.mic && typeof s.mic.seuil === "number" ? s.mic.seuil : 0.1;
    if (etat.niveaux.length) {
      barres.classList.remove("vide");
      const niv = Array(24 - etat.niveaux.length).fill(null).concat(etat.niveaux);
      $$("div", barres).forEach((b, i) => {
        const v = niv[i];
        b.style.height = v == null ? "2px" : `${Math.max(8, Math.sqrt(v) * 100)}%`;
        b.classList.toggle("sous", v != null && v < seuil);
        b.classList.toggle("fort", v != null && v > 0.75);
        b.classList.toggle("vide", v == null);
      });
      const dernier = etat.niveaux[etat.niveaux.length - 1];
      $("#micro-info").textContent = `micro USB · ${Math.round(dernier * 100)} %`;
    } else {
      barres.classList.add("vide");
      $$("div", barres).forEach((b) => (b.style.height = "2px"));
      $("#micro-info").textContent = s && s.mic && !s.mic.ok ? "micro débranché" : "micro : en attente";
    }
  },
};

// ---------------------------------------------------------------------------
// Écran 2 — Déplacement
// ---------------------------------------------------------------------------
let maintien = null;   // { dir, minuteur, bouton } pendant qu'un bouton du pavé est maintenu
let seq = 0;

function corpsMove(dir) {
  const d = etat.deplacement;
  const corps = { mode: d.mode, dir, speed: d.vitesse, ttl_ms: 1000, seq: ++seq };
  if (d.mode === "orbite") Object.assign(corps, { radius: d.rayon, sens: d.sens });
  if (d.mode === "transe") corps.duree_s = d.duree;
  return corps;
}

function relacher() {
  if (!maintien) return;
  const { minuteur, bouton, enVol } = maintien;
  clearInterval(minuteur);
  bouton.classList.remove("actif");
  maintien = null;
  commande("stop", {});
  // Un ordre encore en route pourrait arriver après ce stop : on en renvoie un derrière lui.
  enVol?.finally(() => { if (!maintien) api("POST", "stop", {}).catch(() => {}); });
}

function maintenir(bouton, dir) {
  if (!lireSession() || !MODES_POSSIBLES.includes(etat.deplacement.mode) || !DIRECTIONS_POSSIBLES.includes(dir)) return;
  relacher();
  bouton.classList.add("actif");
  const m = { dir, bouton, enVol: null };
  const envoyer = () => {
    if (m.enVol) return;                 // réseau lent : jamais deux ordres en même temps
    m.enVol = api("POST", "move", corpsMove(dir)).catch((e) => {
      if (maintien !== m) return;
      toast(e.message);
      relacher();
      if (e.statut === 401) { localStorage.removeItem(CLE_SESSION); afficher(); }
    }).finally(() => { m.enVol = null; });
  };
  m.minuteur = setInterval(envoyer, PERIODE_MOVE_MS);
  maintien = m;
  envoyer();
}

// Sécurité : tout ce qui fait perdre le contact avec le bouton arrête les roues.
window.addEventListener("blur", relacher);
window.addEventListener("pagehide", relacher);
document.addEventListener("visibilitychange", () => document.hidden && relacher());

// Pas de km/h affichés : la vitesse réelle de la roue n'est pas encore mesurée.
const nomVitesse = (v) => (v < 0.8 ? "Lente" : v < 1.3 ? "Moyenne" : "Rapide");

// Pourquoi les flèches sont verrouillées (null = avant / arrière disponibles).
function raisonVerrou() {
  if (!lireSession()) return "Tapez d'abord le code d'accès, en haut de l'écran";
  if (etat.apiOk === false) return etat.erreur || "Serveur injoignable";
  if (!etat.status) return "Connexion au robot…";
  if (!robotEnLigne()) return "Robot hors ligne";
  const r = etat.status.roue;
  if (!r || !r.active) return "Roue désactivée sur la Pi";
  if (!r.ok) return "Arduino absent ou débranché";
  return null;
}

const vueDeplacer = {
  periode: 1000,
  html: () => {
    const d = etat.deplacement;
    return `
    <div class="entete"><h1>Déplacement</h1><span class="info">1 roue · test</span></div>
    ${lireSession() ? "" : `<form class="carte" id="form-code" novalidate>
      <div style="display:flex;gap:10px;align-items:center">${ICONES.cadenas}<label for="code" style="font-weight:600">Code d'accès du déplacement</label></div>
      <input id="code" class="champ-code" type="password" autocomplete="current-password" placeholder="••••••">
      <button class="btn-principal" type="submit" id="btn-code">Déverrouiller</button>
      <div class="petit" id="msg-code">Le bouton ARRÊT fonctionne toujours, sans code.</div>
    </form>`}
    <div class="option"><div><div class="t">Roue</div><div class="petit" id="roue-etat">…</div></div><span class="badge gris" id="roue-badge">—</span></div>
    <div class="segments" role="group" aria-label="Mode">
      ${MODES.map((m) => `<button data-mode="${m.id}" aria-pressed="${m.id === d.mode}" class="${m.id === d.mode ? "on" : ""}" ${MODES_POSSIBLES.includes(m.id) ? "" : "disabled"}>${m.label}</button>`).join("")}
    </div>
    <p class="description" id="desc"></p>
    <div class="carte" id="options"></div>
    <p class="raison" id="raison" role="status"></p>
    <div class="pave" id="pave">
      <div class="cercle"></div>
      <button data-dir="avant" aria-label="Avancer (maintenir)" style="left:80px;top:0">${ICONES.haut}</button>
      <button data-dir="arriere" aria-label="Reculer (maintenir)" style="left:80px;bottom:0">${ICONES.bas}</button>
      <button data-dir="gauche" aria-label="Tourner à gauche (maintenir)" style="left:0;top:80px">${ICONES.gauche}</button>
      <button data-dir="droite" aria-label="Tourner à droite (maintenir)" style="right:0;top:80px">${ICONES.droite}</button>
      <div class="centre">Maintenir<br>pour rouler</div>
    </div>
    <p class="petit" style="margin:-4px 0 0;text-align:center">Relâcher = arrêt en moins d'1 s</p>
    <div class="curseur">
      <label for="vit"><span>Vitesse</span><span id="vit-val">${nomVitesse(d.vitesse)}</span></label>
      <input id="vit" type="range" min="0.5" max="1.5" step="0.5" value="${d.vitesse}">
    </div>
    <a href="#/danse" class="option lien-danse">
      ${ICONES.danse}
      <div style="flex:1"><div class="t">Danse</div><div class="petit">Le Kumpo tourne au rythme qu’il entend · simulation NEMA 17</div></div>
      <span class="ocre" aria-hidden="true">›</span>
    </a>
    <button class="btn-arret compact" id="btn-arret">ARRÊT</button>`;
  },
  monter() {
    const d = etat.deplacement;
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    if (MODES_POSSIBLES.includes(params.get("mode"))) d.mode = params.get("mode");

    $("#form-code")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const champ = $("#code"), bouton = $("#btn-code"), msg = $("#msg-code");
      if (!champ.value) return champ.focus();
      bouton.disabled = true;
      try {
        localStorage.setItem(CLE_SESSION, JSON.stringify(await api("POST", "login", { pin: champ.value })));
        if (vueCourante === this) afficher();
      } catch (e) {
        msg.textContent = e.message;
        msg.className = "petit ko";
        champ.value = "";
        bouton.disabled = false;
      }
    });

    const dessinerMode = () => {
      $$(".segments button").forEach((b) => {
        const on = b.dataset.mode === d.mode;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on);
      });
      $("#desc").textContent = MODES.find((m) => m.id === d.mode).desc;
      const opt = $("#options");
      if (d.mode === "glisse") {
        opt.innerHTML = `<div style="display:flex;justify-content:space-between;font-size:13px"><span style="font-weight:600">Direction</span><span class="gris">avant / arrière</span></div><div class="petit">Gauche, droite, ORBITE et TRANSE viendront avec les autres roues.</div>`;
      } else if (d.mode === "orbite") {
        opt.innerHTML = `<div class="curseur"><label for="rayon"><span>Rayon du cercle</span><span id="rayon-val">${virgule(d.rayon)} m</span></label>
          <input id="rayon" type="range" min="3" max="6" step="0.5" value="${d.rayon}"></div>
          <div class="choix"><button data-sens="horaire" class="${d.sens === "horaire" ? "on" : ""}">↻ Horaire</button><button data-sens="antihoraire" class="${d.sens === "antihoraire" ? "on" : ""}">↺ Anti-horaire</button></div>`;
        $("#rayon").addEventListener("input", (e) => { d.rayon = Number(e.target.value); $("#rayon-val").textContent = `${virgule(d.rayon)} m`; });
        $$(".choix button", opt).forEach((b) => b.addEventListener("click", () => {
          d.sens = b.dataset.sens;
          $$(".choix button", opt).forEach((x) => x.classList.toggle("on", x === b));
        }));
      } else {
        opt.innerHTML = `<div class="curseur"><label for="duree"><span>Durée de la transe</span><span id="duree-val">${d.duree} s</span></label>
          <input id="duree" type="range" min="10" max="120" step="10" value="${d.duree}"></div>
          <div style="display:flex;justify-content:space-between;font-size:13px"><span>Lumière + son synchronisés</span><span class="gris">étapes 5 et 6</span></div>`;
        $("#duree").addEventListener("input", (e) => { d.duree = Number(e.target.value); $("#duree-val").textContent = `${d.duree} s`; });
      }
    };
    $$(".segments button").forEach((b) => b.addEventListener("click", () => { d.mode = b.dataset.mode; dessinerMode(); }));
    dessinerMode();

    $("#vit").addEventListener("input", (e) => { d.vitesse = Number(e.target.value); $("#vit-val").textContent = nomVitesse(d.vitesse); });

    $$("#pave button").forEach((b) => {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        b.setPointerCapture(e.pointerId);
        maintenir(b, b.dataset.dir);
      });
      ["pointerup", "pointercancel", "lostpointercapture"].forEach((t) => b.addEventListener(t, relacher));
      b.addEventListener("contextmenu", (e) => e.preventDefault());
    });

    // Une flèche verrouillée laisse passer l'appui jusqu'ici (pointer-events: none) : dire pourquoi.
    $("#pave").addEventListener("pointerdown", (e) => {
      const touchee = $$("#pave button").find((b) => {
        const z = b.getBoundingClientRect();
        return b.disabled && e.clientX >= z.left && e.clientX <= z.right && e.clientY >= z.top && e.clientY <= z.bottom;
      });
      if (touchee) toast(raisonVerrou() || "Gauche et droite viendront avec les autres roues");
    });

    $("#btn-arret").addEventListener("click", async () => {
      relacher();
      if (await commande("stop", {})) toast("Ordre d'arrêt envoyé", "info");
    });
    this.maj();
  },
  maj() {
    const r = robotEnLigne() ? etat.status.roue : null;
    const pret = !!(r && r.ok);
    const raison = raisonVerrou();
    const ligne = $("#raison");
    ligne.textContent = raison ? `Flèches verrouillées. ${raison}` : "Maintenez la flèche du haut ou du bas";
    ligne.classList.toggle("verrouille", !!raison);
    $("#roue-etat").textContent = !robotEnLigne() ? "Robot hors ligne"
      : !r || !r.active ? "Désactivée sur la Pi"
      : !r.ok ? "Arduino absent ou débranché"
      : r.marche ? `En marche · ${r.sens === "arriere" ? "arrière" : "avant"} · niveau ${r.niveau} sur ${r.niveau_max}` : "À l'arrêt";
    const badge = $("#roue-badge");
    badge.textContent = !pret ? "Indisponible" : r.marche ? "EN MARCHE" : "Prête";
    badge.className = `badge ${!pret ? "gris" : r.marche ? "rouge" : ""}`;
    if (maintien && !pret) relacher();
    $$("#pave button").forEach((b) => {
      // Ne jamais désactiver un bouton tenu : son relâchement doit toujours envoyer stop.
      if (maintien?.bouton !== b) b.disabled = !!raison || !DIRECTIONS_POSSIBLES.includes(b.dataset.dir);
    });
  },
  demonter: relacher,
};

// ---------------------------------------------------------------------------
// Écran Danse (depuis Déplacement) — NEMA 17 piloté par le rythme du micro
// ---------------------------------------------------------------------------
const NEMA_TR_MIN = [11, 60];   // vitesse 0 % et 100 % de l'agent, en tours par minute
const EFFETS_DANSE = { resp: "Respiration", vague: "Vague", chase: "Chenillard" };
const trMin = (v) => Math.round(NEMA_TR_MIN[0] + (NEMA_TR_MIN[1] - NEMA_TR_MIN[0]) * v / 100);

function danseActive() {
  const a = etat.danseAttendue;
  const reel = !!(etat.status && etat.status.danse && etat.status.danse.on);
  if (a && Date.now() < a.jusqua && a.valeur !== reel) return a.valeur;
  etat.danseAttendue = null;
  return reel;
}

let dernierCoups = null;

const vueDanse = {
  onglet: "deplacer",
  periode: PERIODE_STATUS_MICRO_MS,
  html: () => {
    return `
    <a href="#/deplacer" class="retour">← Déplacement</a>
    <div class="entete" style="margin-top:-6px"><h1>Danse</h1><span class="info">Simulation : NEMA 17</span></div>
    <div class="carte carte-danse" id="carte-danse">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px">
        <div><div style="font-size:17px;font-weight:700">Mode Danse</div><div class="petit">Le Kumpo tourne au rythme qu’il entend</div></div>
        <button class="interrupteur" id="sw-danse" role="switch" aria-checked="false" aria-label="Mode Danse"><span></span></button>
      </div>
      <div style="display:flex;align-items:center;gap:18px">
        <div class="pulse" id="pulse"><div></div></div>
        <div style="min-width:0">
          <div class="petit">Tempo détecté</div>
          <div class="bpm" id="bpm">—</div>
          <div class="petit" id="danse-etat">—</div>
        </div>
      </div>
      <div class="barres" id="barres">${"<div></div>".repeat(24)}</div>
      <div class="petit" style="display:flex;gap:8px;align-items:center" id="danse-micro">${ICONES.micro}<span>Micro en écoute seulement · voix en direct coupée</span></div>
    </div>
    <div class="carte">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
        <div style="font-size:15px;font-weight:700">Tout est automatique</div><span class="badge gris">rien à régler</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:baseline"><span>Rotation (toupie)</span><span><b class="bpm" style="font-size:28px" id="auto-tr">0</b> <span class="gris">tr/min</span></span></div>
      <div class="jauge-toupie"><div id="auto-jauge"></div></div>
      <div class="rang"><span>Sens</span><span id="auto-sens" class="gris">—</span></div>
      <div class="rang"><span>Lumière</span><span id="auto-lum" class="gris">—</span></div>
      <div class="petit">Le Kumpo tourne sur lui-même sans s’arrêter, de plus en plus vite quand le son devient intense (jusqu’à <span id="auto-max">120</span> tr/min), plus lentement quand il est calme. Silence de 2 s : il freine et s’arrête ; il repart dans l’autre sens. La lumière suit le tempo : respiration (lent), vague (moyen), chenillard (rapide).</div>
    </div>
    <button class="btn-arret compact" id="btn-arret-moteur">ARRÊT DU MOTEUR</button>`;
  },
  monter() {
    dernierCoups = null;
    $("#sw-danse").addEventListener("click", async () => {
      const voulu = !danseActive();
      etat.danseAttendue = { valeur: voulu, jusqua: Date.now() + 5000 };
      const b = $("#sw-danse");
      b.disabled = true;
      this.maj();
      const ok = await commande("danse", { action: voulu ? "on" : "off" });
      if (!ok) etat.danseAttendue = null;
      setTimeout(() => { b.disabled = false; }, 1000);
      this.maj();
    });

    $("#btn-arret-moteur").addEventListener("click", async () => {
      etat.danseAttendue = { valeur: false, jusqua: Date.now() + 5000 };
      if (await commande("nema", { action: "stop" })) toast("Moteur arrêté", "info");
    });
    this.maj();
  },
  maj() {
    const st = etat.status || {};
    const d = st.danse || {};
    const nema = st.nema || {};
    const on = danseActive();
    const sw = $("#sw-danse");
    sw.classList.toggle("on", on);
    sw.setAttribute("aria-checked", on);
    $("#carte-danse").classList.toggle("active", on);

    $("#bpm").textContent = on && d.bpm ? `${d.bpm} BPM` : "—";
    const de = $("#danse-etat");
    if (!robotEnLigne()) { de.textContent = etat.apiOk === false ? "Serveur injoignable" : "Robot hors ligne"; de.className = "petit ko"; }
    else if (nema.ok === false) { de.textContent = "NEMA 17 indisponible"; de.className = "petit ko"; }
    else if (!on) { de.textContent = "Danse arrêtée"; de.className = "petit"; }
    else if (d.rythme) { de.textContent = `Danse en cours · rythme suivi · ${d.coups || 0} coups`; de.className = "petit ok"; }
    else { de.textContent = "En attente d’un rythme…"; de.className = "petit ocre"; }

    // Pulsation à chaque nouveau coup détecté.
    if (typeof d.coups === "number") {
      if (on && dernierCoups !== null && d.coups > dernierCoups) {
        const p = $("#pulse");
        p.classList.remove("bat");
        void p.offsetWidth;
        p.classList.add("bat");
      }
      dernierCoups = d.coups;
    }
    $("#pulse").classList.toggle("actif", on && !!d.rythme);

    const barres = $("#barres");
    const niv = Array(24 - etat.niveaux.length).fill(null).concat(etat.niveaux);
    $$("div", barres).forEach((b, i) => {
      const v = niv[i];
      b.style.height = v == null ? "2px" : `${Math.max(8, Math.sqrt(v) * 100)}%`;
      b.classList.toggle("sous", v != null && v < 0.15);
      b.classList.toggle("vide", v == null);
    });
    $("#danse-micro").classList.toggle("ecoute", on);
    $("#danse-micro span").textContent = st.mic && !st.mic.ok ? "Micro débranché : la danse ne peut pas écouter"
      : on ? "Micro en écoute seulement · voix en direct coupée" : "Le micro écoutera le rythme pendant la danse";

    const actif = on && d.rythme;
    const tr = on && typeof d.tr_min === "number" ? d.tr_min : 0;
    const max = d.tr_min_max || 120;
    $("#auto-tr").textContent = tr;
    $("#auto-max").textContent = max;
    $("#auto-jauge").style.width = `${Math.min(100, (tr / max) * 100)}%`;
    $("#auto-sens").textContent = actif ? (d.sens === "anti" ? "↺ anti-horaire" : "↻ horaire") : on ? "attend du son" : "—";
    $("#auto-lum").textContent = actif && d.effet ? (EFFETS_DANSE[d.effet] || d.effet) : on ? "attend un rythme" : "—";
    $("#auto-sens").className = $("#auto-lum").className = actif ? "ocre" : "gris";

  },
};

// ---------------------------------------------------------------------------
// Écran 3 — Son
// ---------------------------------------------------------------------------
let minuteurVolume = null;
let minuteurVoix = null;

// Micro en direct : l'état demandé l'emporte quelques secondes, le temps que la Pi le confirme.
function microDirectActif() {
  const a = etat.directAttendu;
  const reel = !!(etat.status && etat.status.micro_direct);
  if (a && Date.now() < a.jusqua && a.valeur !== reel) return a.valeur;
  etat.directAttendu = null;
  return reel;
}

const vueSon = {
  html: () => `
    <div class="entete"><h1>Son</h1><span class="info">Sortie : son de la Pi</span></div>
    <div class="lecteur">
      <div style="display:flex;gap:14px;align-items:center">
        <div class="pochette" id="pochette"><div style="height:18px"></div><div style="height:30px"></div><div style="height:22px"></div><div style="height:34px"></div><div style="height:14px"></div></div>
        <div style="min-width:0">
          <div style="font-size:12px;color:var(--ocre);font-weight:600" id="son-etat">—</div>
          <div class="titre-son" id="son-titre">—</div>
          <div class="fichier" id="son-fichier"></div>
        </div>
      </div>
      <div class="commandes">
        <button class="btn-rond" id="btn-prec" aria-label="Son précédent">${ICONES.precedent}</button>
        <button class="btn-lecture" id="btn-lecture" aria-label="Lecture">${ICONES.lecture}</button>
        <button class="btn-rond" id="btn-stop" aria-label="Arrêter le son">${ICONES.stop}</button>
      </div>
    </div>
    <div class="curseur">
      <label for="vol"><span>Volume</span><span id="vol-val">—</span></label>
      <input id="vol" type="range" min="0" max="100" step="1" value="50">
    </div>
    <div class="carte" id="carte-direct">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
        <div><div style="font-size:14px;font-weight:600">Micro en direct</div><div class="petit">La voix du micro sort dans le haut-parleur</div></div>
        <span class="badge gris" id="direct-badge">Coupé</span>
      </div>
      <button class="btn-direct" id="btn-direct" aria-pressed="false">${ICONES.micro}<span id="btn-direct-txt">Activer le micro</span></button>
      <div class="curseur">
        <label for="voix"><span>Volume de la voix</span><span id="voix-val">—</span></label>
        <input id="voix" type="range" min="0" max="100" step="1" value="30">
      </div>
      <div class="petit">Coupure automatique après 5 min. Éloignez le micro du haut-parleur (effet Larsen).</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;justify-content:space-between;font-size:13px"><span class="libelle">Bibliothèque · ~/kumpo/sons</span><span class="gris" id="nb-sons"></span></div>
      <div class="liste" id="liste"></div>
    </div>
    <div class="carte">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
        <div><div style="font-size:14px;font-weight:600">Réagir au public</div><div class="petit">Le micro déclenche lumière et son</div></div>
        <span class="badge gris">Étape 7</span>
      </div>
      <div class="curseur" style="opacity:.5">
        <label for="seuil"><span style="font-weight:400" class="petit">Seuil de déclenchement</span><span>65 %</span></label>
        <input id="seuil" type="range" min="0" max="100" value="65" disabled>
      </div>
    </div>`,
  monter() {
    const sons = () => (etat.status && etat.status.sons) || [];
    const son = () => (etat.status && etat.status.son) || {};

    $("#btn-lecture").addEventListener("click", () => {
      const s = son();
      const choisi = etat.sonChoisi || s.file || sons()[0];
      if (s.etat === "play") return commande("son", { action: "pause" });
      if (s.etat === "pause" && (!choisi || choisi === s.file)) return commande("son", { action: "play" });
      if (!choisi) return toast("Aucun son dans ~/kumpo/sons");
      commande("son", { action: "play", file: choisi });
    });
    $("#btn-stop").addEventListener("click", () => commande("son", { action: "stop" }));
    $("#btn-prec").addEventListener("click", () => {
      const liste = sons();
      if (!liste.length) return;
      const i = liste.indexOf(etat.sonChoisi || son().file);
      const prec = liste[(i - 1 + liste.length) % liste.length];
      etat.sonChoisi = prec;
      commande("son", { action: "play", file: prec });
      this.maj();
    });

    const vol = $("#vol");
    vol.addEventListener("input", () => {
      etat.volumeEnCours = true;
      $("#vol-val").textContent = `${vol.value} %`;
      clearTimeout(minuteurVolume);
      minuteurVolume = setTimeout(() => commande("son", { action: "volume", value: Number(vol.value) }), 250);
    });
    vol.addEventListener("change", () => setTimeout(() => (etat.volumeEnCours = false), 1500));

    $("#btn-direct").addEventListener("click", async () => {
      const voulu = !microDirectActif();
      etat.directAttendu = { valeur: voulu, jusqua: Date.now() + 5000 };
      const b = $("#btn-direct");
      b.disabled = true;
      this.maj();
      const ok = await commande("micro", { action: voulu ? "live_on" : "live_off" });
      if (!ok) etat.directAttendu = null;
      setTimeout(() => { b.disabled = false; }, 1000);
      this.maj();
    });
    const voix = $("#voix");
    voix.addEventListener("input", () => {
      etat.voixEnCours = true;
      $("#voix-val").textContent = `${voix.value} %`;
      clearTimeout(minuteurVoix);
      minuteurVoix = setTimeout(() => commande("micro", { action: "volume", value: Number(voix.value) }), 250);
    });
    voix.addEventListener("change", () => setTimeout(() => (etat.voixEnCours = false), 1500));

    $("#liste").addEventListener("click", (e) => {
      const b = e.target.closest(".piste");
      if (!b) return;
      etat.sonChoisi = b.dataset.file;
      commande("son", { action: "play", file: b.dataset.file });
      this.maj();
    });
    this.maj();
  },
  maj() {
    // Micro en direct
    const direct = microDirectActif();
    const st = etat.status || {};
    $("#carte-direct").classList.toggle("direct-on", direct);
    const bd = $("#btn-direct");
    bd.classList.toggle("on", direct);
    bd.setAttribute("aria-pressed", direct);
    $("#btn-direct-txt").textContent = direct ? "Couper le micro" : "Activer le micro";
    const badge = $("#direct-badge");
    badge.textContent = direct ? "EN DIRECT" : "Coupé";
    badge.className = direct ? "badge rouge" : "badge gris";
    if (!etat.voixEnCours && typeof st.volume_voix === "number") {
      $("#voix").value = st.volume_voix;
      $("#voix-val").textContent = `${st.volume_voix} %`;
    }

    const s = (etat.status && etat.status.son) || {};
    const liste = (etat.status && etat.status.sons) || [];
    const joue = s.etat === "play";
    const courant = s.file || etat.sonChoisi || liste[0];

    $("#son-etat").textContent = !etat.status ? (etat.apiOk === false ? "SERVEUR INJOIGNABLE" : "CONNEXION…")
      : !robotEnLigne() ? "ROBOT HORS LIGNE"
      : ({ play: "EN LECTURE", pause: "EN PAUSE", stop: "À L'ARRÊT" }[s.etat] || "—");
    $("#son-titre").textContent = courant ? titreSon(courant) : "Aucun son";
    $("#son-fichier").textContent = courant || "";
    $("#pochette").classList.toggle("joue", joue);
    const bl = $("#btn-lecture");
    bl.innerHTML = joue ? ICONES.pause : ICONES.lecture;
    bl.setAttribute("aria-label", joue ? "Pause" : "Lecture");

    if (!etat.volumeEnCours && typeof s.volume === "number") {
      $("#vol").value = s.volume;
      $("#vol-val").textContent = `${s.volume} %`;
    }

    $("#nb-sons").textContent = `${liste.length} son${liste.length > 1 ? "s" : ""}`;
    const choisi = etat.sonChoisi || s.file;
    const html = liste.map((f, i) => `
      <button class="piste ${f === choisi ? "on" : ""}" data-file="${esc(f)}">
        <span class="num">${i + 1}</span>
        <span class="nom">${esc(titreSon(f))}</span>
        <span class="tag">${f === s.file && s.etat !== "stop" ? (joue ? "en lecture" : "en pause") : esc(f.split(".").pop().toUpperCase())}</span>
      </button>`).join("") || `<div class="petit">Aucun son reçu de la Pi pour l'instant.</div>`;
    const el = $("#liste");
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  },
};

// ---------------------------------------------------------------------------
// Écran 4 — Lumière (aperçu local ; branché à l'étape 5)
// ---------------------------------------------------------------------------
function couleursLeds() {
  const l = etat.lumiere;
  const c = COULEURS[l.couleur].hex;
  const arc = ["#E5533D", "#E0A93B", "#D8D24A", "#3FB86B", "#3AA7D6", "#4F5BD5", "#9B4FD5", "#D63AA6"];
  const leds = [];
  for (let i = 0; i < 20; i++) {
    let col = c;
    if (l.effet === "rainbow") col = arc[i % arc.length];
    else if (l.effet === "chase") col = i % 4 === 0 ? c : "#2A241E";
    else if (l.effet === "vague") col = i % 6 < 3 ? c : c + "66";
    else if (l.effet === "resp") col = c + "AA";
    else if (l.effet === "son") col = Math.abs(i - 9.5) < 6 ? c : "#2A241E";
    leds.push(col);
  }
  return leds;
}

let minuteurLumiere = null;
function envoyerLumiere() {
  clearTimeout(minuteurLumiere);
  minuteurLumiere = setTimeout(() => {
    const l = etat.lumiere;
    commande("lumiere", {
      power: l.power,
      color: COULEURS[l.couleur].led,
      effect: l.effet,
      brightness: l.luminosite,
      speed: l.vitesse,
    });
  }, 150);
}

const vueLumiere = {
  html: () => {
    const l = etat.lumiere;
    return `
    <div class="entete"><h1>Lumière</h1><span class="info">Ruban WS2812B · 20 LED</span></div>
    ${LUMIERE_ACTIVE ? `<div class="verrou" id="lum-alerte" hidden><span id="lum-alerte-txt"></span></div>` : `<div class="verrou" style="background:var(--surface);border-color:var(--bordure)"><span>Aperçu seulement : le ruban sera piloté à l'étape 5.</span></div>`}
    <div class="apercu">
      <div class="leds" id="leds">${"<div></div>".repeat(20)}</div>
      <div style="display:flex;justify-content:space-between;font-size:12px" class="gris"><span id="lum-etat">Aperçu</span><span style="color:var(--texte);font-weight:600" id="fx-nom"></span></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div class="libelle">Couleur</div>
      <div class="couleurs">${COULEURS.map((c, i) => `<button data-c="${i}" aria-label="${c.name}" style="background:${c.hex}"></button>`).join("")}</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div class="libelle">Effet</div>
      <div class="grille-3 effets">${EFFETS.map((e) => `<button data-e="${e.id}">${e.label}</button>`).join("")}</div>
    </div>
    <div class="curseur">
      <label for="lum"><span>Luminosité</span><span id="lum-val">${l.luminosite} %</span></label>
      <input id="lum" type="range" min="0" max="100" value="${l.luminosite}">
      <label for="vfx" style="margin-top:6px"><span>Vitesse de l’effet</span><span id="vfx-val"></span></label>
      <input id="vfx" type="range" min="1" max="100" value="${l.vitesse}">
    </div>
    <div class="option">
      <div><div class="t">Suivre le mode TRANSE</div><div class="petit">La lumière s’accorde au déplacement</div></div>
      <span class="badge gris">Étape 6</span>
    </div>
    <button class="btn-second" id="btn-eteindre" ${LUMIERE_ACTIVE ? "" : "disabled"}>Éteindre le ruban</button>`;
  },
  monter() {
    const l = etat.lumiere;
    const dessiner = () => {
      const leds = couleursLeds();
      $$("#leds div").forEach((d, i) => {
        d.style.background = leds[i];
        d.style.boxShadow = `0 0 10px ${leds[i]}`;
        d.style.opacity = 0.35 + 0.65 * (l.luminosite / 100);
      });
      $$(".couleurs button").forEach((b) => { const on = Number(b.dataset.c) === l.couleur; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
      $$(".effets button").forEach((b) => { const on = b.dataset.e === l.effet; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
      $("#fx-nom").textContent = `${EFFETS.find((e) => e.id === l.effet).label} · ${COULEURS[l.couleur].name}`;
      if (LUMIERE_ACTIVE) {
        $("#lum-etat").textContent = l.power ? "Ruban allumé" : "Ruban éteint";
        $("#btn-eteindre").textContent = l.power ? "Éteindre le ruban" : "Allumer le ruban";
        $("#leds").style.opacity = l.power ? 1 : 0.25;
      }
      $("#lum-val").textContent = `${l.luminosite} %`;
      $("#vfx-val").textContent = l.vitesse < 34 ? "Lente" : l.vitesse < 67 ? "Moyenne" : "Rapide";
    };
    this.dessiner = dessiner;
    // Tout réglage allume le ruban et envoie l'état complet (regroupé pendant 150 ms).
    const regler = (changement) => {
      Object.assign(l, changement, { power: true });
      etat.lumiereTouchee = Date.now();
      dessiner();
      envoyerLumiere();
    };
    $$(".couleurs button").forEach((b) => b.addEventListener("click", () => regler({ couleur: Number(b.dataset.c) })));
    $$(".effets button").forEach((b) => b.addEventListener("click", () => regler({ effet: b.dataset.e })));
    $("#lum").addEventListener("input", (e) => regler({ luminosite: Number(e.target.value) }));
    $("#vfx").addEventListener("input", (e) => regler({ vitesse: Number(e.target.value) }));
    $("#btn-eteindre").addEventListener("click", () => {
      l.power = !l.power;
      etat.lumiereTouchee = Date.now();
      dessiner();
      envoyerLumiere();
    });
    this.maj();
    dessiner();
  },
  // Reprend l'état réel du ruban envoyé par la Pi (sauf juste après un réglage sur le téléphone).
  maj() {
    const r = etat.status && etat.status.lumiere;
    const alerte = $("#lum-alerte");
    if (alerte) {
      const probleme = !etat.status ? null : !robotEnLigne() ? "Robot hors ligne : le ruban ne reçoit pas les ordres."
        : r && r.ok === false ? "La Pi ne trouve pas le ruban (voir le journal dans Réglages)."
        : !r ? "Cette version de kumpo-agent ne gère pas encore le ruban." : null;
      alerte.hidden = !probleme;
      if (probleme) $("#lum-alerte-txt").textContent = probleme;
    }
    if (!r || Date.now() - etat.lumiereTouchee < 3000) return;
    const l = etat.lumiere;
    const i = COULEURS.findIndex((c) => c.led.toUpperCase() === String(r.color).toUpperCase());
    Object.assign(l, {
      power: !!r.power,
      couleur: i >= 0 ? i : l.couleur,
      effet: EFFETS.some((e) => e.id === r.effect) ? r.effect : l.effet,
      luminosite: typeof r.brightness === "number" ? r.brightness : l.luminosite,
      vitesse: typeof r.speed === "number" ? r.speed : l.vitesse,
    });
    $("#lum").value = l.luminosite;
    $("#vfx").value = l.vitesse;
    this.dessiner?.();
  },
};

// ---------------------------------------------------------------------------
// Écran 5 — Réglages
// ---------------------------------------------------------------------------
function heure(ts) {
  if (!ts) return "";
  const d = new Date(ts < 1e12 ? ts * 1000 : ts);
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

const vueReglages = {
  html: () => `
    <h1>Réglages</h1>
    <section class="section">
      <h2>Chaîne de sécurité</h2>
      <div class="rang"><span>Arrêt d’urgence matériel</span><span class="gris">à installer (étape 6)</span></div>
      <div class="rang"><span>Ordre de déplacement valable</span><span style="font-weight:600">1 s</span></div>
      <div class="rang"><span>Chien de garde de la Pi</span><span style="font-weight:600">1 s</span></div>
      <div class="rang"><span>Chien de garde de l’Arduino</span><span style="font-weight:600">1 s</span></div>
    </section>
    <section class="section">
      <h2>Connexion</h2>
      <div class="rang"><span>Raspberry Pi</span><span id="r-pi">…</span></div>
      <div class="rang"><span>Serveur kumpo-api</span><span id="r-api" class="gris">port 8002 · via Vercel</span></div>
      <div class="rang"><span>Broker MQTT</span><span class="gris">compte « kumpo »</span></div>
      <div class="rang"><span>Arduino (roue)</span><span id="r-roue" class="gris">…</span></div>
    </section>
    <section class="section" style="padding-bottom:8px">
      <h2>Journal</h2>
      <div id="journal"><div class="journal-ligne"><span class="m gris">Chargement…</span></div></div>
    </section>
    <div class="ligne-pied"><span>Kumpo Sentinel</span><span>Version ${VERSION}</span></div>`,
  monter() {
    this.maj();
  },
  maj() {
    const pi = $("#r-pi");
    if (!etat.status) { pi.textContent = etat.apiOk === false ? "inconnu" : "…"; pi.className = "gris"; }
    else if (robotEnLigne()) { pi.textContent = "En ligne"; pi.className = "ok"; }
    else { pi.textContent = "Hors ligne"; pi.className = "ko"; }
    const r = robotEnLigne() ? etat.status.roue : null;
    const ro = $("#r-roue");
    ro.textContent = !r ? "inconnu" : !r.active ? "désactivé" : r.ok ? "Branché" : "Absent";
    ro.className = r && r.active ? (r.ok ? "ok" : "ko") : "gris";
    const a = $("#r-api");
    if (etat.apiOk === false) { a.textContent = etat.erreur || "injoignable"; a.className = "ko"; }
    else if (etat.apiOk) { a.textContent = `OK · ${etat.latence} ms`; a.className = "ok"; }
  },
  majJournal() {
    const ev = [...etat.events].sort((x, y) => (y.ts || 0) - (x.ts || 0)).slice(0, 30);
    $("#journal").innerHTML = ev.length
      ? ev.map((e) => `<div class="journal-ligne"><span class="h">${esc(heure(e.ts))}</span><span class="p ${e.niveau === "alerte" ? "alerte" : ""}"></span><span class="m">${esc(e.msg)}</span></div>`).join("")
      : `<div class="journal-ligne"><span class="m gris">Aucun événement pour l'instant.</span></div>`;
  },
};

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
const VUES = {
  accueil: vueAccueil,
  deplacer: vueDeplacer,
  danse: vueDanse,
  son: vueSon,
  lumiere: vueLumiere,
  reglages: vueReglages,
};

let vueCourante = null;

function afficher() {
  let nom = (location.hash.replace(/^#\/?/, "").split("?")[0]) || "accueil";
  if (!VUES[nom]) nom = "accueil";
  if (!location.hash.startsWith("#/" + nom)) { location.replace("#/" + nom); return; }

  vueCourante?.demonter?.();
  const vue = VUES[nom];
  const racine = $("#app");
  racine.className = `app${vue.nav === false ? " sans-nav" : ""}`;
  racine.innerHTML = vue.html();
  $("#nav").hidden = vue.nav === false;
  $$("#nav .tab").forEach((t) => {
    const on = t.dataset.tab === (vue.onglet || nom);
    t.classList.toggle("on", on);
    if (on) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  });
  vueCourante = vue;
  vue.monter?.(racine);
  window.scrollTo(0, 0);
  demarrerSuivi();
}

window.addEventListener("hashchange", afficher);
afficher();

// ---------------------------------------------------------------------------
// Service worker (installation sur l'écran d'accueil)
// ---------------------------------------------------------------------------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
