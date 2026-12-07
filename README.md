# Deckard 🎞️

**Genèse.** Je partais d'une bibliothèque de photos déjà organisée — souvent par
année, avec des tags sur les personnes, des notes, parfois la géolocalisation —
ce qui me permettait d'exporter les photos que je pressentais pour un livre photo.
Mais à partir de là, aucune des solutions d'impression photo testées (livre photo
Google, « Mon livre photo » de CV…) ne me permettait d'équilibrer facilement les
photos : définir combien de photos mettre par page, garder des pages ou des doubles
pages axées sur une thématique particulière, ou faire le choix, parmi plusieurs
photos un peu similaires, de celle à garder sur une page. J'ai donc vibe-codé ce
logiciel pour m'aider dans cette étape transitoire entre le classement de mes photos
et l'import page par page dans un logiciel tiers dédié à la composition du livre.

Petit clin d'œil : le nom vient de **Deckard**, dans *Blade Runner* — celui qui
garde ses photos sur son piano. 🎹

Application web **100 % locale** : backend Python (bibliothèque standard
uniquement, aucune dépendance à installer) + frontend HTML/CSS/JavaScript
vanilla. **Par défaut**, le serveur n'écoute que sur **127.0.0.1** (aucune exposition
réseau). N'utilisez `--host 0.0.0.0` (LAN) que sur un réseau de confiance : il n'y a
**aucune authentification**, le serveur avertira au démarrage.

## Lancer l'application

```bash
# REMPLACEZ ~/Images/ma-famille par le VRAI chemin de votre dossier de photos :
python3 server.py --root ~/Images/ma-famille --port 8765
# ou sans --root : le dossier sera demandé dans l'interface
#   python3 server.py --port 8765
```

> ⚠️ `--root` doit pointer vers un dossier **existant et accessible en écriture**
> (l'état du projet y est enregistré dans `.deckard/state.json`). Sinon le
> serveur refuse de démarrer avec un message explicite.

Puis ouvrir <http://127.0.0.1:8765/> dans un navigateur. `Ctrl+C` pour arrêter.

## Workflow

1. **Scanner** : indiquez le dossier de vos photos. Chaque photo reçoit une
   date (EXIF `DateTimeOriginal` → sinon date dans le nom de fichier → sinon
   date de modification) et les **groupes chronologiques** (par mois) sont
   créés automatiquement. Les groupes restent réordonnables (glisser-déposer).
2. **Composer les pages** : dans un groupe, cliquez sur une carte de page pour
   la sélectionner, puis cliquez sur des photos « non assignées » pour les y
   ajouter, ou glissez-les. **3 à 7 photos par page** conseillées (compteur
   coloré : rouge si hors limites), **double page** possible (14 conseillées).
   La **surcharge est autorisée** : ajouter au-delà de la limite n'est plus
   bloquant, juste signalé (toast + compteur rouge). Bouton **💬** (à gauche des
   flèches ↑ ↓ d'une page) : ajoute une **tuile de texte** à la page, via une modale
   de saisie. Sur une tuile de texte : icône **💬** pour rééditer le texte, **🗑** pour
   la supprimer, et clic sur la tuile = la remettre dans « Photos non assignées »
   (comme une image). Bouton **⚡ Répartir auto** :
   répartit les photos non assignées du groupe en pages de 5, en respectant
   3–7 par page, dans l'ordre chronologique.
3. **Noter** : `★` = grand intérêt, **note de 0 à 5 étoiles alignée sur la note
   EXIF/XMP du fichier** (`xmp:Rating` / `MicrosoftPhoto:Rating`, celle de
   Lightroom/Explorateur) : à l'import, la note présente dans le fichier est
   **prioritaire** ; à chaque clic sur ★, la note est **réécrite dans le JPEG**
   (paquet XMP, écriture atomique) — le commentaire `dc:description` /
   `UserComment` s'affiche en infobulle. Le **badge ★ en haut à gauche de chaque
   tuile** fait évoluer la note au clic (0 → 1 → … → 5 → 0 ; à 0, l'étoile est
   **blanche**, sinon dorée). `📘` (livre bleu) = photo de moindre intérêt retenue
   pour la **1ère de couverture (recto)**, `📗` (livre vert) = **4ème de couverture
   (verso)** — bouton complémentaire en **vert clair** ; une photo cochée aux deux
   a une bordure **mixte bleu clair + vert clair**. Deux panneaux dédiés (📘/📗)
   dans la barre latérale, **cibles de glisser-déposer** : poser une photo dessus la
   coche automatiquement. `🔍` = **aperçu pleine taille** (visionneuse : `Échap`
   ferme, `←`/`→` naviguent).
4. **Réviser** : glissez une photo d'une page vers une autre, vers les
   « non assignées », ou **vers un autre groupe** dans la barre latérale —
   même après coup. L'état est sauvegardé en continu (`<photos>/.deckard/state.json`).
   La vue **📥 Non assignées** (en haut de la barre latérale) regroupe toutes les
   photos non encore placées dans une page, tous groupes confondus ; on peut les
   filtrer par nom **et par note (étoiles)** grâce au sélecteur ★ de la barre d'outils,
   et les déplacer vers un groupe par glisser-déposer — ou en **cliquant sur la
   photo**, ce qui ouvre une modale de choix du groupe de destination.
   **Fusion de groupes** :
   bouton 🔀 sur un groupe → **modale dans le thème de l'app** : liste scrollable des
   autres groupes à cocher, plus un champ « Nom du groupe fusionné » pré-rempli avec le
   nom actuel (renommable) ; photos et pages sont déplacées dans le groupe cible.
5. **Sauvegarder / reprendre** : le bouton **💾 Sauvegarder** écrit
   `deckard-projet.json` **à la racine du dossier de photos** (état complet du
   travail : groupes, pages, notes, couvertures — **sans copier les images**).
   Re-scannez simplement ce dossier plus tard pour tout retrouver (l'état est
   aussi auto-sauvegardé en continu dans `.deckard/state.json` ; à défaut,
   `deckard-projet.json` sert de reprise).
6. **Exporter le livre** : crée `<photos>/export_livre/` avec **un dossier par
   page** (`page-001 - …`, numérotés dans l'ordre des groupes puis des pages),
   contenant les copies des photos (`01_nom.jpg`, …) et un manifeste
   `page.json` (titre, groupe, double page, intérêt, couvertures recto/verso,
   date EXIF de chaque photo ; les tuiles de texte en `NN_texte.txt` + entrée
   `{"type": "text"}` dans le manifeste), plus les dossiers `couverture/` (recto) et
   `quatrieme-couverture/` (verso) et un `index.json` global.
   Vous pouvez ensuite éditer chaque dossier page par page, sans rien refaire.

## Structure des fichiers

```
server.py            backend (scan EXIF, API JSON, état, export) — stdlib seul
static/index.html    coquille de l'application
static/css/style.css thème sombre moderne
static/js/app.js     état, rendu, glisser-déposer, fusion de groupes, filtres, export
test_deckard.py      test de fumée (génère de fausses photos EXIF, teste l'API)
```

## API (localhost uniquement)

| Route | Rôle |
|---|---|
| `GET /api/state` | état complet du projet |
| `POST /api/state` | enregistre l'état (corps = état complet) |
| `POST /api/scan` | `{root}` : scanne le dossier, crée les groupes chrono, importe les notes EXIF/XMP, renvoie l'état |
| `POST /api/rate` | `{path, interest}` : note 0–5 dans l'état + réécrit `xmp:Rating` dans le JPEG (`fileWritten`) |
| `POST /api/save-project` | écrit `deckard-projet.json` à la racine du dossier (sans copier d'images) |
| `GET /api/image?path=<rel>` | sert une photo (chemin restreint au dossier racine) |
| `POST /api/export` | crée les dossiers par page + couverture + index.json |

## Test

```bash
python3 test_deckard.py
```

## Licence

[MIT](LICENSE) — © 2026 sklaxs. Utilisation, modification et distribution libres
(y compris commerciale) ; seule obligation : conserver la mention de copyright.
La licence porte sur le **code** uniquement. Vos photos ne quittent votre machine
que si vous lancez vous-même le serveur sur le LAN (`--host 0.0.0.0`) : par défaut
il n'écoute que sur 127.0.0.1, sans aucune authentification.
