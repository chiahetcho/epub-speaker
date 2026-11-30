# EPUB Speaker

Une bibliothèque EPUB et un lecteur vocal pour iPhone. L’application fonctionne en local, avec les voix françaises signalées comme locales par le navigateur. Le code est sous licence MIT.

## Installer sur iPhone avec GitHub Pages

1. Crée un dépôt GitHub **public** et ajoute à sa racine tous les fichiers de ce dossier, y compris `.nojekyll`.
2. Dans le dépôt, ouvre **Settings → Pages**. Dans **Build and deployment**, choisis **Deploy from a branch**, puis **main** et **/ (root)**. Enregistre.
3. Une fois le déploiement terminé, ouvre l’adresse affichée par GitHub Pages dans Safari sur l’iPhone. Dans **Partager**, choisis **Sur l’écran d’accueil**. Si le réglage **Ouvrir comme app web** s’affiche, active-le.
4. Ouvre l’icône **EPUB Speaker**, importe un EPUB sans DRM depuis Fichiers, puis choisis une voix et appuie sur **Lire**.

Utilise toujours l’icône pour retrouver la même bibliothèque. Les livres et leur progression sont enregistrés dans IndexedDB sur l’appareil. Effacer les données locales efface les copies importées et les positions. Garde les EPUB d’origine dans Fichiers. La première ouverture a besoin d’une connexion pour charger l’application. Après la mise en cache, l’application est utilisable hors ligne avec les voix locales disponibles.

## Tester sur ordinateur

Depuis ce dossier, exécute `python3 -m http.server 8000` et ouvre `http://localhost:8000` dans un navigateur récent. Les voix proposées varient selon l’appareil.

## Compatibilité

- Sur iPhone, l’import d’EPUB compressés nécessite iOS 16.4 minimum.
- Les EPUB 2 et 3 contenant du texte XHTML sont pris en charge. Les livres protégés par DRM et les livres composés uniquement d’images ne sont pas pris en charge. Limite de 100 Mo par livre.
- La reprise se fait au début de la phrase en cours, ou au début du segment si la phrase est très longue.
- **Lire** prépare et lance automatiquement la voix française locale pour l’écoute écran verrouillé. Le premier lancement télécharge le moteur et le modèle vocal. La lecture commence avec un court passage, puis l’application prépare la suite pendant l’écoute. Attends le début de la lecture pour verrouiller l’écran.
- Le modèle [Piper Siwis](https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0/fr/fr_FR/siwis/low), entraîné sur les [données SIWIS de l’Université d’Édimbourg](https://datashare.ed.ac.uk/handle/10283/2353) sous CC BY 4.0, est exécuté sur l’appareil par ONNX Runtime Web. La prononciation française est produite par [Spellophone](https://github.com/Spelling-Creator/spellophone) sous GPL-3.0-or-later.
- Les voix Apple sont disponibles dans le menu pour l’écoute écran allumé.
- **Chapitre précédent / suivant** va au début du chapitre voisin. La recherche couvre le texte du livre et accepte les mots sans accents.
- Le menu des chapitres utilise la table des matières EPUB 2 ou EPUB 3 et indente les sous-chapitres. La mise à jour est appliquée aux livres déjà importés à leur prochaine ouverture.
- Pour déployer une mise à jour des fichiers, incrémente la version de `cacheName` dans `sw.js`. Une fois la nouvelle version téléchargée, ferme les instances ouvertes de l’appli puis rouvre-la.
