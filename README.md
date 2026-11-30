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
- Pour écouter écran verrouillé, choisis **Préparer l’écoute écran verrouillé**, puis lance la piste audio. Chaque piste couvre jusqu’à 20 minutes à vitesse normale. La voix française eSpeak NG, via [Spellophone](https://github.com/Spelling-Creator/spellophone) sous GPL-3.0-or-later, est distincte des voix Apple. Le navigateur télécharge le moteur et son dictionnaire depuis jsDelivr. La conversion du texte en audio se fait sur l’appareil.
- Pour déployer une mise à jour des fichiers, incrémente la version de `cacheName` dans `sw.js`. Une fois la nouvelle version téléchargée, ferme les instances ouvertes de l’appli puis rouvre-la.
