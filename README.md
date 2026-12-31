# Point Point

Jeu en ligne à deux joueurs : pose tes points aux angles des carreaux, forme le plus de carrés pour gagner. Salon entre amis par mot du salon, recherche d'adversaire par cadence (Chap chap 1 min, Rapide 5 min, Classic temps illimité), pendules d'échecs et Gouassou Time.

Une idée originale de Work'D.

## Stack

- **Next.js** (App Router, TypeScript) — interface + API serveur dans le même projet
- **Postgres** via `pg` (Neon recommandé) — parties, file de recherche d'adversaire
- État de partie autoritaire côté serveur, sondage client toutes les 500 ms, pose optimiste

## Développement local

```bash
npm install
npm run dev
```

Sans `DATABASE_URL`, l'app utilise **PGlite** (Postgres embarqué, données dans `.data/`) : parfait pour tester le flux complet à deux joueurs en local, ouvrir deux navigateurs (ou un navigateur + une fenêtre privée) sur http://localhost:3000.

Avec une vraie base :

```bash
DATABASE_URL=postgresql://… npm run db:init   # crée le schéma (idempotent)
DATABASE_URL=postgresql://… npm run dev
```

Le schéma est de toute façon créé automatiquement au premier appel API.

## Tests

```bash
npm run test:engine                 # règles, pendules, Gouassou Time
npm run build && npm run start      # dans un terminal
npm run test:flow                   # flux deux joueurs via l'API (salon, recherche, revanche, départ)
```

## Déploiement Vercel depuis GitHub

1. Pousser ce dépôt sur GitHub.
2. Sur [vercel.com](https://vercel.com) : **Add New → Project**, importer le dépôt `point-point`. Aucun réglage particulier : Next.js est détecté automatiquement.
3. Ajouter une base Postgres : onglet **Storage** du projet → **Create Database → Neon** (offre gratuite suffisante). Vercel injecte automatiquement `DATABASE_URL` dans les variables d'environnement du projet.
   - Alternative : créer la base sur [neon.tech](https://neon.tech) et coller la chaîne de connexion dans **Settings → Environment Variables** sous le nom `DATABASE_URL`.
4. **Deploy**. Le jeu est en ligne sur l'adresse `*.vercel.app` du projet ; un nom de domaine personnalisé peut être ajouté dans **Settings → Domains**.

### Variables d'environnement

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Chaîne de connexion Postgres (obligatoire en production). Ex. `postgresql://user:password@host/dbname?sslmode=require` |

## Mises à jour

Chaque `git push` sur la branche principale déclenche automatiquement un nouveau déploiement Vercel : aucune synchronisation manuelle. Les déploiements de prévisualisation sont créés pour les autres branches / pull requests, et un retour arrière se fait en un clic depuis l'onglet **Deployments** de Vercel.

Le schéma de base est créé de façon idempotente au démarrage ; si une future version modifie le schéma, ajouter la migration dans `lib/db.ts` (`SCHEMA_SQL`, instructions `IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`) pour qu'elle s'applique au premier appel après déploiement.

## Structure

```
app/page.tsx            page unique du jeu
app/api/action/route.ts API serveur (salons, recherche, coups, présence, revanche…)
components/GameApp.tsx  interface complète (plateau, sons, animations)
lib/engine.ts           moteur de jeu pur et testable (règles, pendules, Gouassou)
lib/db.ts               Postgres (pg) ou PGlite en local, schéma, verrou de mutation
scripts/db-init.mjs     création manuelle du schéma
tests/                  tests moteur + flux deux joueurs
public/logo-*.webp      logos jour (noir) et nuit (blanc)
```
