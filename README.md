# diolla_kumpo — Kumpo Sentinel, application de pilotage

Application web installable (PWA) pour piloter le robot **Kumpo Sentinel** depuis un téléphone :
son, lumière et déplacement.

```
Téléphone (PWA) ──HTTPS──▶ Vercel : /api/kumpo/*  (ajoute la clé X-API-Key)
                                   │ HTTP + X-API-Key
                                   ▼
                    kumpo-api (FastAPI, port 8002) ──MQTT──▶ Mosquitto ──▶ kumpo-agent (Raspberry Pi)
```

## Contenu

| Fichier | Rôle |
|---|---|
| `index.html`, `css/app.css`, `js/app.js` | L'application (5 écrans : Tableau de bord, Déplacement, Son, Lumière, Réglages) |
| `api/kumpo.js` | Fonction serverless Vercel : relaie vers kumpo-api en ajoutant la clé |
| `vercel.json` | Redirige `/api/kumpo/<route>` vers la fonction, en-têtes de sécurité |
| `manifest.json`, `sw.js`, `icons/` | Installation sur l'écran d'accueil |

## État des écrans

| Écran | État |
|---|---|
| Son | Branché : lecture, pause, reprise, arrêt, précédent, volume, bibliothèque, micro en direct (activer / couper, volume de la voix) |
| Tableau de bord | Branché : état du robot en direct (toutes les 2 s), bouton ARRÊT |
| Réglages | Branché : état de la Pi et de l'API, journal (`kumpo/event`) |
| Lumière | Branché : couleur, effet, luminosité, vitesse, allumer / éteindre (`kumpo/cmd/lumiere`) |
| Déplacement | Une seule roue : avant / arrière en mode GLISSEMENT, avec code d'accès. Gauche, droite, ORBITE et TRANSE grisés. ARRÊT fonctionne toujours, sans code. |

## Déploiement sur Vercel

1. Sur vercel.com : **Add New → Project**, importer ce dépôt GitHub.
   Framework Preset : **Other**. Pas de commande de build.
2. **Settings → Environment Variables** (Production et Preview) :

   | Variable | Valeur |
   |---|---|
   | `KUMPO_API_KEY` | la clé de kumpo-api (fichier `kumpo.env` sur le serveur) — obligatoire |
   | `KUMPO_API_URL` | facultatif, par défaut `http://209.38.68.161:8002` |
   | `KUMPO_PIN` | code d'accès du déplacement, 6 caractères au moins ; sans lui, `move` est refusé |
   | `KUMPO_MOVE_ACTIF` | `oui` autorise les ordres de déplacement ; à créer seulement quand la roue est prête |

3. Redéployer après avoir ajouté les variables.

**Aucun secret dans ce dépôt** : la clé est uniquement dans les variables d'environnement de Vercel.

## Sécurité

- **Code d'accès pour le déplacement seulement**, vérifié par la fonction Vercel (`POST login`), qui
  donne un jeton signé valable 12 h. Changer `KUMPO_PIN` annule tous les jetons.
- Son, lumière, micro, danse et ARRÊT n'ont pas de code : ne pas diffuser l'adresse.
- Les ordres de déplacement sont aussi refusés (403) tant que `KUMPO_MOVE_ACTIF` ne vaut pas `oui`.
- La clé `X-API-Key` ne quitte jamais Vercel.
- Seules les routes de kumpo-api prévues sont relayées : `status`, `sons`, `events` (GET) et
  `son`, `lumiere`, `micro`, `danse`, `nema`, `move`, `stop` (POST).
- Déplacement (étape 6) : tant qu'un bouton du pavé est maintenu, l'application envoie un ordre
  `move` toutes les 330 ms, chacun valable 1 s (`ttl_ms: 1000`). Relâcher, quitter l'écran ou
  mettre l'application en arrière-plan envoie `stop`. **Le bouton ARRÊT de l'application ne
  remplace pas l'arrêt d'urgence matériel.**
- Après une mise à jour de l'interface, changer `VERSION` dans `sw.js` pour que les téléphones
  reçoivent la nouvelle version.
