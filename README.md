# diolla_kumpo — Kumpo Sentinel, application de pilotage

Application web installable (PWA) pour piloter le robot **Kumpo Sentinel** depuis un téléphone :
son, lumière et déplacement.

```
Téléphone (PWA) ──HTTPS──▶ Vercel : /api/kumpo/*  (vérifie le code d'accès, ajoute X-API-Key)
                                   │ HTTP + X-API-Key
                                   ▼
                    kumpo-api (FastAPI, port 8002) ──MQTT──▶ Mosquitto ──▶ kumpo-agent (Raspberry Pi)
```

## Contenu

| Fichier | Rôle |
|---|---|
| `index.html`, `css/app.css`, `js/app.js` | L'application (6 écrans : Connexion, Tableau de bord, Déplacement, Son, Lumière, Réglages) |
| `api/kumpo.js` | Fonction serverless Vercel : vérifie le code d'accès et relaie vers kumpo-api |
| `vercel.json` | Redirige `/api/kumpo/<route>` vers la fonction, en-têtes de sécurité |
| `manifest.json`, `sw.js`, `icons/` | Installation sur l'écran d'accueil |

## État des écrans

| Écran | État |
|---|---|
| Connexion | Branché (code vérifié côté serveur par la fonction Vercel) |
| Son | Branché : lecture, pause, reprise, arrêt, précédent, volume, bibliothèque |
| Tableau de bord | Branché : état du robot en direct (toutes les 2 s), bouton ARRÊT |
| Réglages | Branché : état de la Pi et de l'API, journal (`kumpo/event`) |
| Lumière | Aperçu seulement : branché à l'étape 5 (`LUMIERE_ACTIVE` dans `js/app.js`) |
| Déplacement | **Verrouillé** jusqu'à l'étape 6 (`DEPLACEMENT_ACTIF` dans `js/app.js`). Le bouton ARRÊT reste actif. |

## Déploiement sur Vercel

1. Sur vercel.com : **Add New → Project**, importer ce dépôt GitHub.
   Framework Preset : **Other**. Pas de commande de build.
2. **Settings → Environment Variables** (Production et Preview) :

   | Variable | Valeur |
   |---|---|
   | `KUMPO_API_KEY` | la clé de kumpo-api (fichier `kumpo.env` sur le serveur) |
   | `KUMPO_PIN` | le code d'accès de l'application (6 chiffres ou plus) |
   | `KUMPO_API_URL` | facultatif, par défaut `http://209.38.68.161:8002` |

3. Redéployer après avoir ajouté les variables.

**Aucun secret dans ce dépôt** : la clé et le code d'accès sont uniquement dans les variables
d'environnement de Vercel. Changer `KUMPO_PIN` déconnecte tous les téléphones.

## Sécurité

- Le code d'accès est vérifié par la fonction Vercel ; elle délivre une session signée de 12 h.
  Un code faux est refusé après 1,5 s d'attente (ralentit les essais au hasard).
- La clé `X-API-Key` ne quitte jamais Vercel.
- Seules les routes de kumpo-api prévues sont relayées : `status`, `sons`, `events` (GET) et
  `son`, `lumiere`, `move`, `stop` (POST).
- Déplacement (étape 6) : tant qu'un bouton du pavé est maintenu, l'application envoie un ordre
  `move` toutes les 330 ms, chacun valable 1 s (`ttl_ms: 1000`). Relâcher, quitter l'écran ou
  mettre l'application en arrière-plan envoie `stop`. **Le bouton ARRÊT de l'application ne
  remplace pas l'arrêt d'urgence matériel.**
- Après une mise à jour de l'interface, changer `VERSION` dans `sw.js` pour que les téléphones
  reçoivent la nouvelle version.
