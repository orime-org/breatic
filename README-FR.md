<h1 align="center">Breatic</h1>

<p align="center"><strong>L’espace de travail collaboratif avec IA, en temps réel, pour les équipes créatives.</strong></p>
<p align="center">Disponible en ligne · Code source disponible · Navigateur de bureau</p>

<p align="center">
  <a href="https://breatic.ai/?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=repository_listing_202610&amp;utm_content=readme_website_fr">Site web</a> ·
  <a href="https://breatic.ai/login?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=repository_listing_202610&amp;utm_content=readme_fr">Essayer Breatic</a> ·
  <a href="https://youtu.be/mc1XAqtJD_M">Démo de 45 s (anglais)</a> ·
  <a href="docs/USAGE.md">Guide (anglais)</a> ·
  <a href="https://discord.gg/Yeu6A4aejN">Discord</a>
</p>

<p align="center">
  <a href="https://github.com/orime-org/breatic/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/orime-org/breatic?style=flat&amp;color=blueviolet&amp;label=release&amp;display_name=tag"></a>
  <a href="LICENSE"><img alt="License: Breatic Source-Available License 2.0" src="https://img.shields.io/badge/license-BSAL%202.0-blue?style=flat"></a>
  <a href="https://discord.gg/Yeu6A4aejN"><img alt="Discord community" src="https://img.shields.io/badge/discord-join%20community-5865F2?style=flat&amp;logo=discord&amp;logoColor=white"></a>
  <a href="#get-started"><img alt="Quickstart guide" src="https://img.shields.io/badge/quickstart-guide-green?style=flat"></a>
</p>

<p align="center" dir="ltr">
  <a href="README.md">English</a> · <a href="README-CN.md">简体中文</a> · <a href="README-TW.md">繁體中文</a> · <a href="README-JA.md">日本語</a> · <a href="README-KO.md">한국어</a> · <a href="README-ES.md">Español</a> · <a href="README-PT-BR.md">Português</a><br>
  <a href="README-DE.md">Deutsch</a> · <strong>Français</strong> · <a href="README-AR.md">العربية</a> · <a href="README-RU.md">Русский</a> · <a href="README-UK.md">Українська</a> · <a href="README-TR.md">Türkçe</a> · <a href="README-TH.md">ภาษาไทย</a>
</p>

---

Réunissez le brief, les scènes et les médias dans un même projet. Rédigez dans les espaces document, générez et affinez les ressources dans les espaces canevas, et travaillez avec un agent IA et vos collaborateurs en conservant le contexte de la production.

Le service hébergé propose un forfait Découverte gratuit. Les crédits de génération IA s’achètent séparément et ne sont pas inclus dans les abonnements. Consultez les [tarifs et crédits][hosted-pricing].

L’interface est disponible en 14 langues : English, 简体中文, 繁體中文, 日本語, 한국어, Español, Português (Brasil), Deutsch, Français, العربية, Русский, Українська, Türkçe et ไทย.

## Un projet, quatre espaces de création collaboratifs

Dans Breatic, vous pouvez revoir le scénario, explorer des pistes visuelles, mettre en place les scènes et agencer les plans au fil du projet. En équipe, chacun peut travailler en même temps dans le même projet.

| Fonctionnalité | **Breatic** | Higgsfield | TapNow | LibTV | Luma | LTX Studio |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Documents collaboratifs** | ✅ | ✗ | ✗ | ✗ | ✗ | ✗ |
| **Canevas collaboratif** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Édition 3D collaborative** | ✅ | ✗ | ✗ | ✗ | ✗ | ✗ |
| **Timeline collaborative** | ✅ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Prévisualisation 3D | ✅ | ✅ | ✅ | ✅ | ✗ | ✗ |
| Montage sur timeline | ✅ | ✗ | ✅ | ✅ | ✗ | ✅ |
| Agent de projet | ✅ | ✅ | ✅ | ✅ | ✅ | ✗ |
| Relecture des reformulations | ✅ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Partage avec l’équipe | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

La collaboration permet à plusieurs personnes de modifier le même espace de travail en temps réel. Vous pouvez examiner les changements proposés par l’agent avant de décider de les appliquer au texte d’origine. La comparaison s’appuie sur les informations publiques disponibles au 18 novembre 2026. ✅ indique une prise en charge confirmée et ✗ indique qu’elle n’a pas pu être confirmée à partir des informations publiques.

![Variantes d’images de café sur le canevas Breatic à côté du chat du projet ; interface en anglais](docs/images/readme/workspace-en.png)

## Ce que vous pouvez faire

| Fonctionnalité | Utilisation |
| --- | --- |
| **Projets avec plusieurs espaces** | Organiser le brief, les scènes et les pistes créatives dans des onglets distincts. |
| **Espaces document** | Rédiger des scripts, descriptions de plans et listes de production avec du texte mis en forme. |
| **Espaces canevas** | Disposer références et médias sur un canevas infini ; générer et affiner des ressources avec des prompts, des modèles et des références. |
| **3D (DEV)** | Placer des objets intégrés, des modèles glTF importés et des modèles générés par IA dans une scène partagée et modifier leur position, rotation et échelle. |
| **Timeline (DEV)** | Agencer vidéos, images, audio et texte sur des pistes partagées, depuis les médias du projet ou des fichiers locaux importés ; chaque piste accepte tout type de clip : déplacer, rogner, scinder, dupliquer et supprimer des clips, annuler ses propres modifications et prévisualiser la séquence. Ajouter des animations web terminées depuis les espaces animation sous forme de clips qui suivent l’horloge de la timeline ; chaque ajout est une copie indépendante. Les vidéos, images, textes et animations web de toutes les pistes sont lus ensemble comme des calques superposés, et les clips vidéo et audio sont mixés, chacun à son propre volume ; sélectionner un calque dans l’aperçu pour le déplacer, le mettre à l’échelle, l’étirer ou le faire pivoter, ou saisir sa position et sa taille. Choisir le format de l’image parmi sept préréglages (16:9, 9:16, 1:1, 4:3, 4:5, 2:3, 21:9) au bout de la barre de lecture ; les calques gardent leur place dans l’image. |
| **Animation (DEV)** | Décrire une animation web et la faire créer par DeepSeek, suivre les exécutions terminées, en cours et en échec, lire et parcourir les résultats terminés, modifier un résultat pour en obtenir un nouveau, annoter des moments avec ses collaborateurs, exporter un résultat en vidéo et placer la vidéo sur un canevas. Pour l’instant, la version web ne permet pas de créer un nouvel espace animation ; celui qu’un projet possède déjà fonctionne comme décrit. |
| **Agent IA dans le projet** | Échanger des idées, fournir le contexte du document ou du canevas et examiner les propositions avec vos ressources. |
| **Collaboration en temps réel** | Inviter des collaborateurs, définir les droits d’accès et travailler sur des canevas, documents, scènes 3D, timelines et espaces animation synchronisés. |

Les médias pris en charge comprennent les images, la vidéo, l’audio et les ressources 3D. La génération dépend des fournisseurs configurés et de l’accès aux modèles. Canevas et Document sont disponibles ; 3D et Timeline portent la mention **DEV** aux deux endroits où l’on crée un espace. La timeline actuelle permet l’édition et la prévisualisation de vidéos, d’images, d’audio, de texte et d’animations web sur n’importe quelle piste ; l’espace animation crée, modifie et exporte des animations web, disponibles uniquement sur les instances qui les activent. L’export vidéo de la timeline est prévu. Les annotations au sein de la scène 3D sont en développement.

## Examiner les modifications ensemble

Gardez les décisions à côté du travail. Un collaborateur peut modifier la direction partagée pendant que l’équipe compare deux images de scène. L’agent peut proposer une réécriture avant de remplacer un passage du document : l’équipe décide quoi conserver.

![Direction partagée à côté de deux images de scène ; interface en anglais](docs/images/readme/shared-direction.png)

![Proposition de réécriture avec actions de commentaire et de remplacement ; interface en anglais](docs/images/readme/agent-review.png)

Ces captures proviennent d’un véritable projet d’exemple ; l’histoire et les ressources servent d’illustration.

## Un parcours créatif : une vidéo de café de 30 secondes

Un **studio** regroupe projets et ressources. Un **projet** réunit une production ; ses **espaces** répartissent le travail par scène, livrable ou direction créative.

1. **Rédigez le brief** dans un espace document : histoire, public, dialogues et direction visuelle.
2. **Travaillez avec l’agent :** apportez le contexte pertinent au chat, discutez des plans et examinez ses propositions.
3. **Développez chaque scène** dans un espace canevas : choisissez un modèle configuré, ajoutez prompts et références, puis comparez les variantes.
4. **Révisez et livrez :** sélectionnez les ressources avec vos collaborateurs et téléchargez-les pour la production.

Vous pouvez nommer les espaces « Ouverture · 0–10 s », « Scène principale · 10–20 s » et « Fin · 20–30 s ». Ces noms servent à planifier ; ils ne fixent pas la durée des clips et n’assemblent pas automatiquement une vidéo. Utilisez la timeline pour l’agencement et la prévisualisation, puis votre logiciel de montage pour la finition et l’export. Voir l’[exemple illustré (anglais)](docs/USAGE.md#example-from-a-brief-to-a-visual).

<a id="get-started"></a>

## Bien démarrer

- **Service hébergé :** [ouvrez Breatic][hosted-app] dans un navigateur de bureau, puis créez un compte ou connectez-vous.
- **Installation autonome :** suivez le [guide personnel et réseau local (anglais)](self-host/LOCAL.md).
- **Développement :** consultez la [mise en place de l’environnement (anglais)](self-host/DEVELOPMENT.md).

Configurez votre studio personnel, créez un projet et utilisez **+** pour ajouter des espaces document, canevas, 3D ou timeline. Commencez par un brief, importez des références ou placez des objets 3D intégrés. Le [guide d’utilisation (anglais)](docs/USAGE.md) présente les [raccourcis clavier](docs/USAGE.md#keyboard-shortcuts).

### Avant d’auto-héberger

L’installation utilise des images Docker publiées pour le web, l’API, les tâches en arrière-plan et la collaboration, avec PostgreSQL et Redis. Les transferts et le traitement des médias utilisent un Ingest Worker et un conteneur média dans **votre compte Cloudflare**, avec stockage dans votre bucket R2. Les appels IA utilisent vos comptes fournisseurs et vos quotas, ou une seule clé de la [passerelle Orime](https://token.orime.ai) qui couvre tous les modèles.

Il ne s’agit pas d’une installation hors ligne ou entièrement locale. L’accès en réseau local nécessite un HTTPS de confiance. Les services cloud et les appels aux modèles peuvent être payants ; SMTP, la connexion Google et la recherche sont optionnels ; la vente de crédits ou d’abonnements ne peut être activée qu’avec une autorisation écrite d’Orime, Inc. (sections 10 et 11 de LICENSE). Suivez le guide pour configurer et vérifier le cloud. L’étape initiale Node/pnpm/Wrangler est une opération de déploiement, pas un serveur de développement à maintenir pour l’usage quotidien.

## État, aide et contributions

Le service hébergé est disponible et le développement continue ; les mentions DEV et limites ci-dessus restent applicables. Consultez les [versions publiées](https://github.com/orime-org/breatic/releases).

[Signaler un problème](https://github.com/orime-org/breatic/issues/new?template=bug_report.yml) · [Proposer une fonctionnalité](https://github.com/orime-org/breatic/issues/new?template=feature_request.yml) · [Discord](https://discord.gg/Yeu6A4aejN)

Pour les vulnérabilités, utilisez le canal privé décrit dans [SECURITY.md](SECURITY.md). Le projet utilise TypeScript, React/Vite, Hono, PostgreSQL, Redis/BullMQ et Hocuspocus/Yjs, ainsi qu’un Cloudflare Worker distinct pour les transferts.

[Contribuer](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Tests](docs/TEST-MANDATE.md)

[Site web](https://breatic.ai) · [X](https://x.com/breatic_ai) · [YouTube](https://www.youtube.com/@breatic_ai) · [Instagram](https://www.instagram.com/breatic_ai)

## Licence et usages autorisés

Breatic est un logiciel **à code source disponible** sous la [Breatic Source-Available License 2.0](LICENSE), une licence dérivée de l’Apache License 2.0 avec des conditions supplémentaires. Ce n’est pas une licence open source approuvée par l’OSI.

- Vous pouvez obtenir, modifier et auto-héberger Breatic pour un usage personnel, pour un groupe privé non commercial ou pour un usage au sein de votre organisation, y compris dans votre entreprise, sans frais de licence logicielle (section 10 de LICENSE).
- Vous pouvez créer et vendre des œuvres créatives avec Breatic, comme des films, des publicités, des images, de l’audio et des ressources 3D ; les sections 10 et 13 de LICENSE en fixent les conditions.
- Sans autorisation écrite distincte d’Orime, Inc., une instance que vous exploitez doit fonctionner en mode d’auto-déploiement (Self-Deployment Mode) : l’achat de crédits dans l’application, les adhésions payantes, les abonnements et les autres fonctionnalités d’exploitation payante restent désactivés (section 10 de LICENSE).
- Mettre Breatic, ou un ensemble substantiel de ses fonctionnalités de plateforme, à la disposition de personnes extérieures à ces usages dans un but commercial nécessite une autorisation écrite distincte (section 11 de LICENSE).
- Laissez le nom Breatic et le logo fourni visibles dans la zone d’identité de l’application et gardez les mentions de licence et d’attribution accessibles (section 12 de LICENSE). Orime, Inc. est un concédant de licence autorisé des marques Breatic ; [TRADEMARKS.md](TRADEMARKS.md) décrit les règles relatives à la marque.
- Les versions publiées sous une licence antérieure, y compris AGPL-3.0-only, conservent la licence sous laquelle elles ont été publiées (section 15 de LICENSE).

L’intégralité des conditions figure dans [LICENSE](LICENSE).

### Contenu généré

Les opérateurs et utilisateurs de chaque instance doivent veiller au respect du droit applicable — droits d’auteur, marques, vie privée, protection des données, diffamation et modération —, détenir les droits nécessaires sur leurs entrées et leurs utilisations ultérieures, et modérer les contenus dans leur contexte d’utilisation. Orime, Inc. ne garantit ni l’exactitude, ni la légalité, ni l’originalité, ni la sécurité du contenu généré.

Les composants tiers et leurs notices figurent dans [THIRD-PARTY.md](THIRD-PARTY.md).

[hosted-app]: https://breatic.ai/login?utm_source=github&utm_medium=referral&utm_campaign=repository_listing_202610&utm_content=readme_fr
[hosted-pricing]: https://breatic.ai/pricing/?utm_source=github&utm_medium=referral&utm_campaign=repository_listing_202610&utm_content=readme_pricing_fr

© 2026 Orime, Inc.
