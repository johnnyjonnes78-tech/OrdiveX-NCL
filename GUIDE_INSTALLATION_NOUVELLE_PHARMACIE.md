# Guide d'installation OrdiveX — Nouvelle pharmacie

Ce guide couvre la mise en place complète d'OrdiveX pour une nouvelle pharmacie,
de la création du projet Supabase jusqu'à la synchronisation vérifiée. Suivez les
étapes dans l'ordre.

## Migration 9.13.17 — fichier à exécuter sur les pharmacies existantes

**Fichier à migrer : [`migration_caisse_colonnes_9_13_17.sql`](./migration_caisse_colonnes_9_13_17.sql)**

Pour savoir si une pharmacie en a besoin, exécuter d'abord
[`diagnostic_prerequis_9_13_17.sql`](./diagnostic_prerequis_9_13_17.sql) (lecture
seule, aucune donnée consultée). Il rend cinq contrôles et nomme lui-même le
script à exécuter.

| Contrôle | Si `MANQUANT` ou `PARTIEL` | Gravité |
|---|---|---|
| Fonction de stock (`ordivex_stock_apply`) | `supabase_activer_stock_sans_blocage.sql` | **bloquant pour le stock** — prérequis antérieur à 9.13.17 |
| `cashRegister.category` | `migration_caisse_colonnes_9_13_17.sql` | à corriger : sans elle, les salaires et avances RH saisis sur un poste apparaissent dans le journal de caisse des **autres** postes |
| 4 colonnes de détail de caisse | `migration_caisse_colonnes_9_13_17.sql` | **facultatif** : champs lus uniquement par le module RH, qui reste local |
| Une des 24 tables absente | comparer au fichier d'installation complet | **bloquant pour cette table** |
| Droits du rôle `authenticated` | accorder `SELECT, INSERT, UPDATE, DELETE` | **bloquant** |

La migration ne contient que des `ADD COLUMN IF NOT EXISTS` : aucune donnée
modifiée ni supprimée, et elle est rejouable sans danger (vérifié par deux
exécutions successives sur PostgreSQL dans `tests/prerequis-9-13-17.cjs`).

**Après la migration**, sur chaque poste de la pharmacie :
*Paramètres → Cloud & Sync → « Réparer l'envoi Cloud »*, pour que les mouvements
de caisse **déjà enregistrés** repartent avec leurs champs complets. Sans ce
clic, seuls les futurs mouvements en bénéficient.

**Aucune migration n'est nécessaire pour les correctifs de synchronisation du
stock de 9.13.17** (file d'envoi, marge d'horloge, identifiants, écritures
locales) : ils sont entièrement côté client.

Une pharmacie **neuve** n'a rien à migrer : le fichier d'installation complet
contient déjà ces colonnes et se termine par ce même diagnostic.

## Quel script pour quelle pharmacie (décision du 20/12/2026)

Exécuter d'abord `supabase_diagnostic_synchronisation_9_13_8.sql` (lecture seule) sur le projet, puis choisir selon le résultat :

| Résultat du diagnostic | Script à exécuter | Pourquoi |
|---|---|---|
| `controle_actif = true` | [supabase_desactiver_controle_poste.sql](./supabase_desactiver_controle_poste.sql) | Des postes sont bloqués (« Poste non autorisé », erreur 403). La fonction de stock est déjà là ; seul le verrouillage est retiré. |
| `controle_actif = false` **et** `fonction_stock_presente = false` | [supabase_activer_stock_sans_blocage.sql](./supabase_activer_stock_sans_blocage.sql) | Sans la fonction `ordivex_stock_apply`, l'application ne peut pas envoyer le stock : chaque vente ou entrée reste en file locale. Ce script l'installe **sans** verrouillage de poste. |
| `controle_actif = false` **et** `fonction_stock_presente = true` | Rien | État correct : le stock part, aucun poste n'est bloqué. |

Le mode `preparation` de `supabase_mise_a_jour_pharmacie_existante_9_13_8.sql` n'installe **pas** la fonction de stock (il sort avant). Ne jamais basculer ce fichier en `activation` : cela rétablirait le blocage des postes.

## Choisir le fichier SQL pour le projet de la pharmacie

| Situation | Fichier à exécuter en entier dans le SQL Editor | Effet |
|---|---|---|
| Pharmacie déjà activée en 9.13.8 avec `controle_actif = true` et `fonction_stock_presente = true` | [migration_connexion_employes_9_13_9.sql](./migration_connexion_employes_9_13_9.sql) | Une exécution par projet. Les comptes, les postes inscrits et le stock sont conservés. |
| Pharmacie sur une ancienne version ou en mode `preparation` | [supabase_mise_a_jour_pharmacie_existante_9_13_8.sql](./supabase_mise_a_jour_pharmacie_existante_9_13_8.sql) | Cette édition inclut la connexion des employés en 9.13.9. La préparation et l’activation restent distinctes. |
| Projet neuf et vide | [supabase_installation_complete_nouvelle_pharmacie.sql](./supabase_installation_complete_nouvelle_pharmacie.sql) | Installe les tables, les colonnes et la fonction de synchronisation du stock. Le registre de postes est créé mais **volontairement non activé** (décision du 20/12/2026 : aucun poste ne doit jamais être bloqué) — `controle_actif` reste `false`. Continuer à l’étape 1. |

**Les anciennes caisses 9.13.7 ne peuvent plus envoyer le stock une fois le contrôle 9.13.8 activé.** Tant qu’elles sont utilisées, conserver le mode `preparation` sur la pharmacie existante. Le fichier historique `supabase_schema.sql` contient des suppressions de tables. Ne jamais l’exécuter sur une pharmacie en activité.

### Pharmacie dont le contrôle de stock 9.13.8 est déjà actif

1. Vérifier le nom du projet, sauvegarder la base et les caisses, contrôler la restauration sur une copie. Vérifier que les comptes OrdiveX actifs sont synchronisés dans `app_users`. Remplacer les mots de passe par défaut ou divulgués avant d’ouvrir l’accès aux nouveaux navigateurs.
2. Dans le SQL Editor du projet, exécuter uniquement `migration_connexion_employes_9_13_9.sql`. Le résultat attendu est `connexion_employes_installee = true` avec le nombre de comptes actifs. Si le nombre vaut zéro, vérifier les comptes sur la caisse de référence. Le fichier ajoute deux tables privées de sessions et de limitation des tentatives, des fonctions, un déclencheur de révocation et des règles d’accès. Il ne modifie aucune quantité.
3. Utiliser le client 9.13.9. Tester avec un profil de navigateur distinct relié au bon projet. Suivre la procédure de connexion de l’étape 5. Vérifier les quantités et la file sur la caisse de référence et sur le nouveau poste. Ne pas créer une vente fictive sur une base en activité.
4. Répéter cette mise à jour SQL une fois pour chaque projet de pharmacie concerné. Le nombre de postes inscrits manuellement peut rester inchangé. La publication du client web ne modifie aucune base.

### Pharmacie en préparation ou antérieure à la version 9.13.8

1. Vérifier le projet Supabase choisi. Sauvegarder la base et les caisses, tester la restauration sur une copie et relever les quantités. Contrôler les opérations en attente sur **chaque** caisse. Ne jamais vider son stockage.
2. Exécuter le fichier de mise à jour sans modification. Il installe le registre privé et le diagnostic. Les droits des tables métier restent en place. Sur une ancienne base, le résultat attendu est `preparation` avec `controle_actif = false` et `fonction_stock_presente = false`. Relancer la préparation sur une base migrée conserve les inscriptions et les protections.
3. Terminer la synchronisation des anciennes caisses et suspendre les écritures. Vérifier qu’un compte administrateur actif dispose d’un identifiant unique et d’un mot de passe personnel dans `app_users`. Vérifier que les autres comptes sont synchronisés. Remplacer les mots de passe par défaut ou divulgués. Préparer le client 9.13.9 sur chaque caisse.
4. Dans le SQL Editor, changer uniquement `SET LOCAL ordivex.mode_9138 = 'preparation';` en `SET LOCAL ordivex.mode_9138 = 'activation';` et exécuter de nouveau le fichier entier. Le script vérifie qu’un poste autorisé ou un administrateur actif identifiable existe déjà. Les restrictions, la fonction de stock et la connexion des employés sont activées dans une même transaction.
5. Vérifier que `controle_actif`, `fonction_stock_presente` et `connexion_employes` valent tous `true`. Se connecter selon l’étape 5 et contrôler les quantités avant la reprise. En cas d’erreur, conserver la base et les données des caisses. Repasser en `preparation` ne désactive pas le contrôle.

En mode `preparation`, les erreurs de lecture de `invoices`, `shifts`, `insurances` et `insurancePayments` peuvent persister. Sur les anciens projets sans privilèges sur ces tables, le mode `activation` accorde la lecture, la création et la modification au rôle `authenticated` après installation du filtre de poste. Il conserve les droits partiels personnalisés. Il crée aussi `inventories` et `inventoryAdjustments` si elles manquent. Si le script précédent est resté ouvert dans le SQL Editor, remplacer son contenu par la dernière version du fichier avant la bascule.

Après activation, sur chaque caisse concernée par les erreurs de lecture, utiliser **Paramètres → Cloud & Sync → Récupérer depuis le Cloud (PULL)** pour vérifier à nouveau les tables précédemment absentes. Contrôler les quantités et la file de stock. Un message de récupération partielle exige un nouveau contrôle avant reprise des saisies. Éviter toute réinitialisation ou renvoi forcé.

### Maintenance des fichiers SQL

Les fichiers complets de mise à jour et d’installation sont produits par `node tests/prepare-supabase.cjs --write`. Le générateur assemble les sources du schéma et des compléments pour la base neuve, sans le nettoyage initial. Le bloc commun provient de `migration_acces_9_13_8.sql`, `activation_acces_9_13_8.sql`, `migration_stock_9_13_8.sql` et `migration_connexion_employes_9_13_9.sql`. Vérifier avec `node tests/prepare-supabase.cjs --check`, puis tester les deux parcours avec `node tests/stock-concurrency.cjs --installation` sur PostgreSQL local.

## Compléments historiques pour les anciennes versions

Les correctifs ci-dessous concernent des fonctionnalités antérieures. Ils sont déjà inclus dans l’installation complète. Vérifier les colonnes de la pharmacie existante avant de choisir un complément.

### Pharmacie déjà en place avant le 29/10/2026 ?

Si la pharmacie a été installée **avant** ce déploiement, exécutez, dans son
projet Supabase existant :

1. **`ajout_colonnes_paiement_facture_categorie_caisse.sql`** (statut de
   paiement des factures fournisseurs, catégorie des mouvements de caisse
   manuels, acceptation des Conditions d'Utilisation)
2. **`ajout_colonnes_sales_dettes_assurance.sql`** ⚠️ **CRITIQUE** — corrige
   un bug grave : un règlement de dette (créance patient ou assurance) se
   faisait normalement sur le moment, mais réapparaissait "en cours" après
   fermeture/réouverture de l'app ou sur un autre appareil. La table
   `sales` n'avait jamais les colonnes nécessaires à ce règlement
   (`creditStatus`, `paidAt`, `paidDate`, `paidMethod`, et les champs
   assurance), donc le règlement ne quittait jamais l'appareil d'origine —
   un pull ultérieur re-téléchargeait la version toujours non-réglée
   restée sur Supabase et écrasait la version locale correctement réglée.

(ces deux scripts sont idempotents, sans danger sur des données réelles,
et équivalents à ré-exécuter `supabase_nouvelle_pharmacie_complements.sql`
en entier — mais plus rapides puisqu'ils ne touchent qu'aux colonnes
manquantes).

### Pharmacie déjà en place avant le 07/11/2026 ?

Si la pharmacie a été installée **avant** la fonctionnalité "Historique de
la valeur du stock" (v9.13.0), exécutez en plus, dans son projet Supabase
existant :

1. **`creer_table_stock_value_snapshots.sql`** — crée la table
   `stockValueSnapshots` (absente du schéma avant cette version). Sans ce
   script, la fonctionnalité continue de fonctionner en local sur chaque
   appareil (IndexedDB), elle attend juste silencieusement avant de se
   synchroniser entre les postes de la pharmacie.

### Pharmacie déjà en place avant le paiement partiel / la suppression patient (v9.13.3) ?

Si la pharmacie a été installée **avant** ces deux fonctionnalités, exécutez
en plus, dans son projet Supabase existant :

1. **`ajout_paiement_partiel_et_suppression_patient.sql`** — ajoute
   `sales.amountPaid`/`lastPaymentAt`/`lastPaymentMethod` (acompte à la
   vente à crédit, règlements de dette en plusieurs fois) et
   `patients.deletedAt`/`deletedBy` (suppression douce d'un patient — son
   historique d'achat reste intact). Même conséquence que les autres
   colonnes manquantes sans ce script : ces deux fonctionnalités marchent
   en local sur chaque appareil, mais ne se synchronisent jamais entre
   postes ni vers le cloud.

⚠️ **Étape supplémentaire OBLIGATOIRE après le script n°2, sur CHAQUE
appareil de la pharmacie** (pas seulement celui où le SQL a été exécuté) :

> **Paramètres → Cloud → Zone Sensible → "Réparer l'envoi Cloud"**

Sans cette étape, chaque appareil continue de retirer ces champs de ses
envois (il a mis en cache "ces colonnes n'existent pas" avant que le script
SQL ne les crée) — le bug persisterait malgré le script SQL. Cette action
vide ce cache et renvoie tout ce qui n'a encore jamais atteint Supabase, y
compris les dettes déjà réglées localement.

---

## Étape 1 — Créer le projet Supabase

1. Sur [supabase.com](https://supabase.com), créez un **nouveau projet**.
2. Notez le mot de passe de base de données choisi (gardez-le en lieu sûr — pas
   nécessaire pour la suite, mais utile en cas de problème).
3. Attendez que le projet soit complètement provisionné (quelques minutes).

## Étape 2 — Exécuter le schéma SQL

Dans le SQL Editor du projet vide, exécuter **uniquement** `supabase_installation_complete_nouvelle_pharmacie.sql` en entier. Le script refuse un projet déjà installé et annule la transaction en cas d’erreur. Vérifier le résultat : zéro poste enregistré, `controle_actif = false`, **`fonction_stock_presente = true`** et `connexion_employes = false` (le registre reste inerte — aucun poste n'est bloqué, mais la fonction de synchronisation du stock, elle, doit bien être présente). Poursuivre avec le client à jour.

> Si `fonction_stock_presente` vaut `false`, la synchronisation s'arrêtera dès la première réception ou vente, et les ventes, patients et caisse cesseront aussi de partir : le client appelle `ordivex_stock_apply` sans vérifier son existence. Ré-exécuter le script sur un projet neuf, ou appliquer `migration_stock_9_13_8.sql` sur un projet déjà installé.

## Étape 3 — Activer la connexion anonyme

Dans le tableau de bord Supabase : **Authentication → Sign In / Providers →
Anonymous Sign-Ins** → activez le bouton, puis **sauvegardez explicitement**
(ne pas se fier au seul changement visuel du bouton).

La session Supabase identifie le navigateur. Sur un nouveau poste, le serveur vérifie ensuite le compte OrdiveX de l’employé avant de lui donner accès à la synchronisation.

## Étape 4 — Récupérer l'URL et la clé API

Dans **Project Settings → API** :

- **Project URL** : ressemble à `https://xxxxxxxxxxxxx.supabase.co`
- Utiliser la clé publique du projet, par exemple une clé `sb_publishable_…`. Ne jamais mettre un secret administrateur ou une clé `service_role` dans l’application.

⚠️ **Piège vécu en production** : copiez **uniquement** l'URL ou la clé, jamais
toute la ligne d'un fichier `.env` (ex. ne collez pas
`NEXT_PUBLIC_SUPABASE_URL=https://xxx.supabase.co`, collez seulement
`https://xxx.supabase.co`). Une URL ou une clé avec un préfixe de variable
d'environnement collé devant est invalide et fait échouer la synchronisation
**sans aucune erreur visible nulle part** — c'est la cause la plus fréquente
d'un "rien ne se synchronise" en nouvelle installation.

## Étape 5 — Configurer l'app

**Option A — Lien de configuration pour un nouvel appareil**

Remplacer l’adresse de l’application par celle du client 9.13.9 vérifié, puis renseigner l’URL et la clé publique du projet.

```
https://<domaine-du-client-9.13.9>/<chemin>/?sb_url=<URL_SUPABASE_ENCODÉE>&sb_key=<CLE_PUBLIQUE>
```

Utiliser un profil de navigateur distinct par pharmacie. Conserver les données et la file d’envoi de toute ancienne caisse. Sur un nouveau profil, la première connexion au projet doit se faire en ligne.

**Option B — Saisie manuelle**

Dans l'app : **Paramètres → Cloud → Zone Sensible — Configuration du Serveur**,
collez l'URL et la clé (voir avertissement de l'étape 4), **Enregistrer la
configuration Cloud**. L'app recharge automatiquement.

### Première connexion sur un poste de la pharmacie

- Sur un projet entièrement neuf, le propriétaire crée d’abord le premier administrateur dans le **Table Editor** du projet, table `app_users`. Choisir un `id` numérique unique, un `name`, un `username` unique, un `password` personnel fort, le rôle `admin` et `active = true`. Vérifier au préalable que la table est vide. Ne jamais remplacer le compte d’un projet existant.
- Ouvrir le lien de configuration de la pharmacie en ligne. Saisir le nom d’utilisateur et le mot de passe OrdiveX. Entrer le PIN habituel ou choisir un premier code personnel si demandé. Sur un nouveau navigateur, aucun identifiant technique n’est à copier dans le SQL Editor.
- Attendre la récupération du catalogue et comparer les quantités avec la caisse de référence avant toute vente. Le compte doit être actif sur le serveur et le projet doit correspondre à la pharmacie. Un poste explicitement bloqué garde son interdiction.
- La connexion d’un employé sur un nouveau poste donne une session serveur de 24 heures au maximum. À son expiration, se reconnecter. Une déconnexion en ligne ferme cette session. Une déconnexion pendant une coupure ferme la session locale, la session distante peut subsister jusqu’à son expiration. Les anciens postes autorisés manuellement conservent leur accès historique.
- Après une première connexion réussie, le poste peut réutiliser le compte local pendant une coupure. À la reconnexion, il demande la vérification du compte avant d’envoyer les opérations. Si le serveur refuse, conserver la file et se reconnecter avec un compte valide. Ne pas ressaisir les ventes.
- Cette version conserve le stockage historique des mots de passe OrdiveX en clair. Protéger les accès administrateur, les profils locaux et les sauvegardes. Ne pas partager les exports ni les identifiants.

## Étape 6 — Terminer la configuration de la pharmacie

Sur une base neuve, compléter les informations de la pharmacie dans les paramètres du compte administrateur, créer les comptes employés, puis attendre la fin de la synchronisation. Créer ou importer le catalogue avant les premières ventes. Sur une base existante, vérifier le catalogue récupéré avant toute nouvelle saisie.

## Étape 7 — Vérifier la synchronisation

1. Vérifier l’accès du poste et la file d’envoi dans **Paramètres → Cloud & Sync → Contrôler le stock de cette caisse**.
2. Dans Supabase : **Table Editor**, vérifiez que `app_users` et `settings`
   contiennent bien des lignes, puis que `products`/`stock` se remplissent après
   l'ajout du catalogue.

---

## Dépannage — problèmes déjà rencontrés en production

| Symptôme | Cause probable | Solution |
|---|---|---|
| Rien n'arrive sur Supabase, aucune erreur nulle part | URL ou clé collée avec un préfixe (`NEXT_PUBLIC_...=`) | Étape 4 — ne garder que la valeur pure |
| Rien n'arrive, `Authentication > Users` reste vide | Connexion anonyme non activée/sauvegardée | Étape 3 |
| Poste non autorisé | Ce message ne doit plus jamais apparaître depuis le 20/12/2026 (contrôle de poste désactivé côté client). S'il apparaît quand même, c'est que la pharmacie a `controle_actif = true` côté serveur (vérifier avec `supabase_diagnostic_synchronisation_9_13_8.sql`) | Exécuter `supabase_desactiver_controle_poste.sql` sur cette pharmacie, puis revérifier que `controle_actif` vaut `false`. |
| Des tables sont encore indiquées comme absentes après la migration | Cache de la caisse ou migration incomplète | Utiliser **Récupérer depuis le Cloud (PULL)** et contrôler les erreurs de lecture. Si elles persistent, vérifier le schéma et les droits du poste. |
| Installation refusée sur une base existante | Tables déjà présentes | Vérifier le projet et utiliser le script de mise à jour. Ne jamais supprimer les tables pour contourner le refus. |
| Ticket/devis imprimé illisible à un endroit précis | Bug d'affichage ponctuel déjà corrigé (v9.10.30+) | Vérifier que l'app est à jour |
| Une dette (créance patient/assurance) réglée revient "en cours" après fermeture/réouverture de l'app ou sur un autre poste | Colonnes `sales` manquantes côté Supabase (corrigé v9.11.0+) | `ajout_colonnes_sales_dettes_assurance.sql` **puis** "Réparer l'envoi Cloud" sur CHAQUE appareil — voir section "Pharmacie déjà en place" ci-dessus |
| Historique de la valeur du stock (Pilotage & Contrôle de Gestion) vide ou jamais synchronisé entre postes | Table `stockValueSnapshots` absente côté Supabase (pharmacie installée avant v9.13.0) | `creer_table_stock_value_snapshots.sql` — voir section "Pharmacie déjà en place avant le 07/11/2026" ci-dessus |
| Un acompte à la vente à crédit, ou un règlement de dette partiel, n'apparaît que sur l'appareil où il a été saisi | Colonnes `sales.amountPaid`/`patients.deletedAt` absentes côté Supabase (pharmacie installée avant v9.13.3) | `ajout_paiement_partiel_et_suppression_patient.sql` — voir section "Pharmacie déjà en place avant le paiement partiel" ci-dessus |
