# OrdiveX — audit du stock et préparation de la version 9.13.8

18 décembre 2026 · Analyse du code de la version 9.13.7 · Correctif 9.13.8 testé en environnement isolé

## Mise à jour du 19 décembre 2026 — essai local 9.13.9

Le client 9.13.9 est servi sur `http://127.0.0.1:9139/`. GitHub Pages reste en 9.13.8. Seule la base Supabase de la pharmacie de test a reçu l’activation du stock et des comptes employés. L’accès accordé au navigateur QA existant a été conservé. Le compteur `postes_enregistres` porte sur les inscriptions manuelles historiques. Il peut rester à un après une connexion réussie sur un nouveau navigateur.

### Contrôles effectués

- La sauvegarde protégée du 19 décembre à 10 h 31 UTC contient les 31 tables publiques, 4 486 lignes et les 80 règles d’accès d’origine. La restauration locale et le passage par `pg_dump` et `pg_restore` ont conservé les données. Cette archive concerne le schéma public et ses données. Elle ne permet pas à elle seule de restaurer les identités Supabase Auth et les objets privés.
- La simulation sur Supabase a été annulée avant l’activation définitive. La comparaison des valeurs des colonnes initiales par table a trouvé zéro écart avant et après activation. Les 509 soldes sans fiche et leurs 37 028 unités ont été conservés sans réattribution. Aucun rapprochement automatique ne peut être justifié avec les références disponibles.
- Les 31 tables ont le filtre d’accès attendu. Les six tables du diagnostic ont les droits de lecture nécessaires. La bibliothèque Supabase du client a ouvert une session temporaire, confirmé que le service de connexion était disponible et vérifié que neuf tables ne renvoyaient aucune ligne avant identification. La session de contrôle a été retirée.
- En transaction sur Supabase, un compte fictif sans poste préinscrit a été soumis au contrôle du PIN. Les essais couvrent le refus d’un mauvais PIN, l’accès au seul compte de l’employé, la vente, le renvoi idempotent et la déconnexion. La transaction a été annulée et les 31 tables comparées à nouveau sans différence.
- Dans Chrome, les 18 vérifications du parcours employé avec service simulé, les 100 contrôles de stock, les 34 contrôles des sauvegardes et les cinq contrôles de restauration interrompue sont passés. L’archive web hors ligne a restauré 50 000 produits, 50 000 soldes, 50 000 lots et 200 000 mouvements avec comparaison des données.
- Sur PostgreSQL local, huit ventes en concurrence, chacune envoyée deux fois, ont donné les quatre refus attendus sans double comptabilisation ni écriture partielle. Les essais de charge et de restauration ont porté sur 50 003 produits et 200 012 mouvements.

### Limites avant une diffusion plus large

L’essai utilisateur du client local avec son compte habituel reste à confirmer. Vérifier les quantités, la file et la reprise sur deux profils distincts de la pharmacie de test. Aucun autre projet ne doit être migré au titre de cet essai. La [procédure de mise à jour](./GUIDE_INSTALLATION_NOUVELLE_PHARMACIE.md) distingue le projet déjà activé en 9.13.8, une base en préparation et une installation neuve.

Les anciennes caisses autorisées conservent leur mode d’accès. Les sessions employé expirent au bout de 24 heures au plus. En cas de déconnexion hors réseau, la session distante peut rester valide jusqu’à son expiration. L’application historique conserve encore les mots de passe en clair et gère les permissions métier principalement dans le client. Remplacer les mots de passe divulgués et ceux par défaut avant tout élargissement des essais.

## Conclusion du 18 décembre 2026

**Avis du 18 décembre 2026 — déploiement suspendu.** Les trois anomalies initiales ont passé les essais locaux. Les écritures testées en parallèle et après coupure ne présentent ni perte ni double comptabilisation. Ces résultats ont une portée limitée aux scénarios exécutés. **509 lignes de stock totalisant 37 028 unités n’ont aucune fiche produit.** La pharmacie de test présente également des accès excessifs. Le registre de la pharmacie de test contient un poste vérifié. Le contrôle des accès reste désactivé. Les deux migrations qui modifient les droits métier et le stock ont été testées sur des copies isolées. Aucune publication GitHub Pages n’a été effectuée.

**Contrôle en ligne du 18 décembre à 23 h 54 UTC.** Depuis la copie de 19 h, les cinq unités vendues et les deux unités retournées expliquent la baisse nette de trois unités. L’unique nouveau solde nul correspond à une vente de la dernière unité. Les anciens soldes sans fiche restent isolés de cette analyse.

**Caisse locale vérifiée séparément.** L’export du 18 décembre à 18 h 46 contient 261 unités. Les trois soldes à zéro résultent de sorties retrouvées sur des tickets. Les deux autres fiches du filtre de rupture ne présentent aucune entrée. Cette caisse fonctionne sans projet Supabase.

Une rupture affichée sans vente peut venir d'une quantité réellement écrasée, d'une fiche sans stock initial, d'un décalage entre lots et total ou d'une indisponibilité à la vente. Le code comportait plusieurs chemins compatibles avec les signalements. Faute de journaux et de données des pharmacies concernées, l'origine de chaque incident reste à établir.

Le correctif conserve le dernier total connu lorsqu'une baisse distante reste inexpliquée. Il suspend les opérations du produit jusqu'à réception d'une chaîne de mouvements cohérente. Un mouvement isolé doit justifier toute la variation. Les conflits persistants demandent un contrôle humain.

## Situation à la fin des essais du 18 décembre 2026

| Périmètre | Résultat |
|---|---|
| Références anciennes | Les 509 soldes sont conservés. Les recherches de correspondances dans les journaux, factures, mouvements, archives et lots n’ont trouvé aucun code stable pour les rattacher. L’utilisateur n’a pas d’export antérieur. |
| Sauvegarde | Deux copies chiffrées sur le poste et restaurations locales contrôlées. La restauration d’une sauvegarde gérée par Supabase vers un projet distinct reste à vérifier. |
| Projet de test en ligne | Migration initiale `ordivex_9138_registre_postes_inactif` appliquée. Un poste enregistré, contrôle désactivé, 80 règles métier conservées. |
| Identification du navigateur | Session de la pharmacie en ligne vérifiée et inscrite sous `QA-9.13.8`. Diagnostic positif sous le rôle de cette session. Aucun accès attribué sur la base de l’identifiant de la caisse locale. |
| Accès et écritures de stock | Les scripts d’activation et de stock ont été exécutés sur les copies isolées uniquement. La fonction de stock est absente des tables en service. |
| Pilote | Deux caisses de test sur l’API Supabase avec données fictives. Le pilote métier sur les postes de la pharmacie et la publication générale demeurent suspendus. |

Les fichiers de sauvegarde et le stockage du navigateur peuvent contenir des identifiants de connexion. Les conserver en lieu sûr. Après exposition d’un mot de passe, le remplacer sur la caisse et sur tout autre compte qui utilise la même valeur. Ne jamais envoyer les valeurs du stockage local dans une assistance technique.

## Principaux constats et protections

| Parcours | Risque observé dans le code | Comportement de la version proposée |
| --- | --- | --- |
| Création d'une fiche | Une quantité absente pouvait être interprétée comme zéro | Le filtre « Rupture » inclut les fiches vierges sous « Sans stock initial ». Une ligne absente avec des lots existants reste à vérifier. Aucun zéro ni mouvement fictif n'est enregistré. |
| Affichage et contrôle des écarts | Les compteurs mélangeaient les fiches vierges et les soldes à zéro. Les quantités orphelines restaient hors catalogue. | Les compteurs et les filtres distinguent les ruptures confirmées des fiches sans stock initial. Le filtre combiné reste disponible. Les références sans fiche sont signalées à part et exportables en CSV avec le droit d’export du stock. Un transfert groupé ignore les lots sans fiche et les produits inactifs. |
| Dates de péremption | Le catalogue montrait la date du lot et la modification lisait uniquement la fiche. Les colonnes de péremption et de lot étaient ignorées lors de certains imports. | Le catalogue, le détail et le formulaire indiquent la première échéance des lots actifs encore en stock. La date de la fiche reste modifiable séparément. Les colonnes de lot et de péremption sont reprises du CSV fournisseur lorsqu'elles sont reconnues. |
| Saisie rapide, création depuis Entrée Stock | Enregistrements séparés, doublons, risque d'une fiche sans quantité associée | La création et la saisie de quantité sont regroupées. La saisie rapide refuse les doublons repérés par nom, dosage et forme. Les codes automatiques sont générés sans dépendre du nombre de fiches. |
| CSV catalogue | Une quantité importée sur une fiche existante pouvait être interprétée comme un nouveau solde | Seules les nouvelles fiches peuvent recevoir un stock initial. Les quantités existantes sont conservées. L'import se fait par blocs de 250 fiches. |
| Entrées, commandes, factures et CSV de stock | Lecture d'un ancien total, lots et pièces enregistrés séparément, lignes de livraison ambiguës | L'entrée s'ajoute au solde relu dans la transaction. Une réception déjà terminée est refusée. L'annulation d'une facture vérifie les lots liés. Deux lignes fournisseur pour le même article d'une réception demandent une vérification. |
| Vente, retour, annulation | Ticket ou débit partiel après interruption, conversion d'unités et réaffectation à un lot erroné | Ticket, lignes, débits et mouvements sont enregistrés ensemble dans IndexedDB. La caisse utilise les lots disponibles en rayon par date de péremption croissante. Les nouvelles lignes conservent la répartition des lots et le facteur de conversion. |
| Inventaire, ajustements et destruction | Champ vide, état périmé ou ancienne correction automatique pouvant modifier des quantités | Les quantités invalides et les totaux périmés sont refusés. Le contrôle des écarts ne réécrit aucun solde. Une destruction explicite enregistre la sortie. |
| Réserve, péremption et rappel | Confusion entre stock physique et quantité vendable | Un transfert conserve le total. Un lot bloqué ou rappelé reste physiquement compté. Une modification de la date de la fiche ne remplace plus les dates de tous les lots. |
| Synchronisation de plusieurs postes | Publication partielle des tickets, conflit sur le total, perte de réponse | Les nouvelles écritures du registre et leur opération en attente partagent une transaction IndexedDB. La fonction SQL verrouille les produits dans un ordre stable, vérifie les écarts antérieurs, applique les variations et enregistre un reçu unique. La caisse relance la même opération après interruption. |
| Sauvegarde et restauration | Un ancien bouton de sauvegarde ignorait les factures et la file de stock. Un fichier tronqué ou plus récent pouvait supprimer un ticket ou modifier une quantité sans justification. | Export manuel et automatique issu d’une même transaction. Vérification de l’empreinte si disponible, des pièces liées, des mouvements, des versions et de la file avant remplacement. La copie de secours reste distincte de la dernière sauvegarde automatique. |
| Rattachement à une pharmacie | Une opération créée avant toute configuration pouvait partir vers le projet configuré plus tard. L’ancien formulaire enregistrait séparément l’adresse et la clé. | Le lien, les paramètres et la récupération par lien utilisent la même transaction. Une caisse contenant déjà du stock local sans projet doit être rapprochée séparément. Un changement de pharmacie requiert un profil distinct. L’envoi vérifie la destination avant de transmettre les opérations. |
| Connexion après coupure | Droit administrateur exigé pour restaurer les comptes avant connexion, lecture en échec assimilée à une liste vide, synchronisation complète au démarrage | Lecture transactionnelle des comptes, récupération ciblée et bornée, contrôle des comptes désactivés et validation de la session après confirmation locale. La récupération hors ligne est réservée à une copie associée à la même pharmacie et à une table vide. |
| Redémarrage par le lien d’installation | Un paramètre contenant le domaine Supabase détournait la navigation. Le secours visait la racine du site au lieu du sous-dossier. Des scripts manquaient au cache. | L'application distingue l’hôte du paramètre, conserve le cache précédent jusqu’à installation complète et ne met pas le lien de configuration en cache. Un changement de projet par lien et le paramètre reset ne suppriment plus les données du poste. |

## Contrôles effectués

- 100 vérifications dans Chrome avec IndexedDB réel, sur une origine locale jetable. Commande reproductible `node tests/stock-browser.cjs`. Le réseau Supabase et les services annexes sont simulés.
- 34 contrôles de sauvegarde, de restauration et de diagnostic du poste avec `node tests/stock-browser.cjs --backup`. Le test charge le module des paramètres et récupère le contenu JSON produit par la commande de sauvegarde manuelle. Il teste aussi les anciennes copies sans empreinte. Les six cas problématiques reproduits avant correction sont tous refusés sans changement des données contrôlées.
- Cinq contrôles avec `node tests/stock-browser.cjs --restore-crash`, réussis trois fois de suite. Le test maintient la transaction ouverte après avoir relu le nouveau solde de 8 dans IndexedDB. Il force l’arrêt du navigateur avant validation, puis ouvre le même profil hors ligne. Les sept tables sont identiques au témoin indépendant, avec 12 unités, deux opérations en attente et aucune vente partielle. Les empreintes des copies de secours et de la dernière sauvegarde automatique sont valides. Deux restaurations successives de cette dernière donnent un seul ticket, une seule sortie de 4 et trois opérations en attente. Cette fermeture de processus ne simule pas une panne physique du disque.
- Vérification du filtre « Rupture » avant et après la première entrée, de la modification d'une fiche issue d'une facture de deux lots, du traitement des lots épuisés et bloqués ainsi que de l'import de lignes CSV reconnues ou à identifier.
- Une réponse tardive confirmant zéro après une entrée de 12 laisse 12 en attente d'envoi. Deux entrées simultanées de 5 et 8 sur un solde de 12 donnent 25.
- Une baisse distante de 20 à zéro sans justificatif conserve 20. Un autre mouvement ne la débloque pas. Le mouvement correspondant permet le passage à zéro dans les deux ordres de réception.
- Après une réponse perdue sur un envoi de 9, la reprise conserve 9. L'entrée suivante de 2 porte le stock à 11.
- Contrôle syntaxique de 37 fichiers JavaScript, cohérence du cache hors ligne avec la version et contrôle du diff Git.
- Deux installations successives de chacun des trois scripts sur PostgreSQL 18 éphémère. Les essais partent de droits larges, avec des règles permissives. Le test refuse l’activation sans poste, une table exposée hors périmètre, l’auto-enregistrement, la lecture et l’écriture par un poste inconnu, la lecture après révocation, une suppression de produit et une remise à zéro directe. La création sur un identifiant portant un stock sans fiche est refusée dans Chrome et dans PostgreSQL. Les droits sont aussi contrôlés dans la base restaurée.
- Huit demandes de connexion simultanées déclenchent une seule ouverture de session simulée. Une erreur de lecture de session ne déclenche aucune nouvelle inscription. Le refus de synchronisation conserve les opérations, la quantité et le curseur de lecture. Le formulaire et le diagnostic du poste restent utilisables après coupure.

### Essais après correction

| Scénario | Résultat observé |
|---|---|
| Deux profils Chrome, panier sur le même lot, quantité initiale 10 | 2 tickets, débits de 3 et 4, solde 3 et lots 3 sur les deux caisses et PostgreSQL |
| Entrée de 5 sur 10, réponse HTTP tronquée après validation, entrée de 2 hors ligne, arrêt forcé du navigateur, restauration puis reprise | 17 en stock et 17 en lots, deux mouvements de réception uniques, file vide |
| Zéro distant après 20 avec une seule sortie de 1 | 20 conservé, produit en attente de justification |
| Huit ventes concurrentes envoyées deux fois chacune sur 10 | 8 unités débitées, 8 tickets supplémentaires, 2 unités restantes |
| Même identifiant avec contenu différent, survente, inventaire périmé et collision de ligne en fin d’écriture | Quatre rejets, aucun débit ni ticket partiel |
| Authentification après arrêt | Compte local actif accepté, mot de passe incorrect et compte inactif refusés, secours hors ligne testé sans session. Au retour du réseau, récupération ciblée du compte absent en conservant les deux autres |
| Lanceur hors ligne dans le sous-dossier OrdiveX-NCL avec réseau du site coupé | Formulaire et connexion utilisables depuis le lien de configuration après installation du cache |
| Chrome et IndexedDB, réseau coupé | Archive du pilote du 18 décembre. Chargement de 50 000 produits, 50 000 soldes, 50 000 lots et 200 000 mouvements synthétiques en 171,1 s. Sauvegarde et contrôles en 14,1 s. Après vidage de ces quatre tables fictives, restauration et comparaison des 350 000 lignes en 175,2 s. Tous les champs d’origine concordent. La dernière sauvegarde automatique est conservée. |
| PostgreSQL | 50 003 produits, 50 003 soldes, 50 004 lots, 200 012 mouvements, 10 ventes, 10 lignes et 12 reçus. Export par pg_dump, restauration vers une autre base par pg_restore. Effectifs et empreintes de toutes les lignes identiques pour les sept tables |

Pour reproduire les tests sous Windows, utiliser Node, Chrome et PostgreSQL 18. Les chemins se règlent avec `CHROME_PATH` et `PG_BIN`. Les commandes `node tests/stock-browser.cjs`, `node tests/stock-browser.cjs --backup`, `node tests/stock-browser.cjs --restore-crash`, `node tests/stock-concurrency.cjs` et `node tests/stock-pwa.cjs` utilisent des profils jetables. Le scénario à deux caisses de `tests/stock-registers.cjs` est partagé par les essais locaux et PostgREST. La charge synthétique mesure le stockage dans le navigateur. La durée d’un import métier complet via Internet reste à mesurer.

### Pharmacie de test en ligne

Le 17 décembre 2026, les compteurs exacts de l’API donnent 1 122 produits, 1 045 lignes de stock, 1 047 lots, 1 057 mouvements, 4 ventes et 7 lignes de vente. Aucun doublon de stock par produit. Le premier contrôle comparait les stocks aux lots. Il ne vérifiait pas la présence de la fiche dans le catalogue. Le contrôle élargi a mis en évidence un écart majeur.

| Indicateur | Mesure |
|---|---:|
| Quantité totale des lignes de stock | 74 097 |
| Unités rattachées à une fiche accessible | 37 069 |
| Unités sans fiche accessible | **37 028** |
| Lignes de stock sans fiche, toutes positives | 509 |
| Lots sans fiche | 510, totalisant les mêmes 37 028 unités |
| Mouvements sans fiche | 513 |
| Fiches actives sans ligne de stock ni mouvement correspondant | 586 |
| Fiches avec ligne de stock | 536 |
| Lignes de stock explicitement à zéro | 1 |

Les 509 lignes sans fiche pointent vers des identifiants compris entre 1 et 1 054. Les 1 122 fiches accessibles portent des identifiants de 1 096 à 2 217. Les dates de dernière mise à jour disponibles pour les 509 lignes et les 586 fiches sans stock tombent toutes le 26 juillet 2026. Aucune des sept lignes de vente visibles ne porte ces anciens identifiants. Ces observations justifient la recherche d’un réimport, d’une suppression ou d’un changement d’identifiant. Elles ne prouvent aucune de ces causes. Les lignes sans fiche et les nouvelles fiches sans stock ne sont pas interchangeables.

**Conséquence possible.** Une recherche dans le catalogue peut indiquer une fiche sans stock alors que des quantités subsistent sous d’autres identifiants. La disparition physique d’unités n’est pas établie. Rechercher un export antérieur au 26 juillet, les codes stables, les pièces de réception et les journaux d’import. Vérifier chaque correspondance avec la pharmacie avant toute correction. Ne pas décaler les identifiants, additionner les soldes ni recréer les lots automatiquement.

**Reprise en ligne.** Le test `node --use-system-ca tests/stock-supabase-read.cjs` lit les variables d’environnement `NEXT_PUBLIC_SUPABASE_URL` et `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Une passerelle locale limite les requêtes aux champs de contrôle du catalogue, des stocks, lots et mouvements. Deux profils Chrome temporaires utilisent la bibliothèque Supabase de l’application et son code de récupération vers IndexedDB. Sur deux passages, la coupure simulée pendant la seconde page arrête la caisse B à 1 000 mouvements sur 1 057. Après reprise, les deux caisses ont les mêmes effectifs et les mêmes empreintes des colonnes contrôlées. Le rafraîchissement incrémental ne modifie aucune empreinte. Le test retourne une erreur de cohérence tant que des identifiants sans fiche subsistent. Aucun essai de vente distante n’est inclus dans ce résultat. La sonde de lecture publique simule uniquement le diagnostic de poste d’un projet antérieur au registre. Elle n’a pas vocation à tester les autorisations d’une base migrée.

**Visibilité.** Le contrôle SQL du 18 décembre avec les droits du projet confirme les 509 références manquantes observées avec la clé publique puis avec une session utilisateur anonyme. Le diagnostic en lecture seule `tests/supabase-stock-links.sql` fonctionne avant migration. Le contrôle après migration `tests/supabase-stock-monitor.sql` inclut aussi les références manquantes.

### Contrôles Supabase du 18 décembre 2026

L’adresse du projet et la connexion OAuth ont été vérifiées avant chaque contrôle. Les essais sur le moteur PostgreSQL de Supabase ont utilisé des copies de la structure des tables de la pharmacie pour les données fictives. Un deuxième protocole a exercé les écritures à travers la véritable API PostgREST. Les règles d’accès n’ont pas été appliquées aux tables métier du projet. La synchronisation en temps réel reste à vérifier sur les postes du pilote.

| Essai | Résultat |
|---|---|
| Entrée de 10 puis deux ventes de 3 et 4, chaque requête rejouée | Stock 3, lot 3, 2 tickets, 3 mouvements et 3 reçus sous le rôle authenticated |
| 50 000 produits et 200 000 mouvements fictifs supplémentaires | 50 001 produits et 200 003 mouvements. Stock et lots de 500 003 unités. Aucun écart de quantité avec les mouvements |
| Deux transactions SQL sur des connexions PostgreSQL distinctes | Chevauchement mesuré de 427 ms. Les soldes de départ étaient identiques. Le renvoi de la seconde vente retourne la même empreinte de reçu |
| Réception de 5 sur 10, nouvelle réception de 2, puis renvoi de la première opération | Stock et lots de 17, reçu initial inchangé. Les deux ventes et les deux réceptions produisent au total 4 mouvements et 4 reçus |
| Restauration temporaire de l’état courant des tables du projet | Aller-retour JSON et comparaison de toutes les colonnes ligne par ligne. Aucune différence sur 1 122 produits, 1 045 stocks, 1 047 lots, 1 057 mouvements, 4 ventes, 7 lignes de vente et 1 facture |
| Accès et stock après les trois migrations sur huit tables isolées | Poste enregistré accepté. Poste inconnu sans accès au stock, aux reçus et à la fonction de vente. Remise à zéro directe bloquée après les ventes. Solde et lots de 3, deux tickets et trois reçus. Deux inventaires testés dans des sous-transactions annulées avant les ventes. Aucun schéma de test restant. |
| Deux caisses Chrome, deux sessions Supabase et appels via PostgREST | Deux ventes sur le même produit ont ramené 10 à 3. Une entrée de 5 avec réponse interrompue puis 2 hors ligne ont porté le second produit de 10 à 17. Après arrêt brutal, restauration et renvoi, quatre opérations distinctes, quatre reçus, deux tickets et quatre mouvements. Le troisième solde témoin est resté à 20. |

Toutes les tables temporaires ont été annulées et le schéma distinct de concurrence a été supprimé. Les contrôles à la clôture de cet essai, avant les opérations du soir, ont confirmé 4 tickets, 1 057 mouvements et 74 097 unités dans les tables de la pharmacie. La copie temporaire de l’état courant ne valide ni la disponibilité ni la restauration d’une sauvegarde historique gérée par Supabase.

Le premier essai du contrôle des écritures directes a échoué sur le serveur hébergé à la création de la fonction avec un paramètre personnalisé. Le correctif limite ce paramètre à la transaction et le désactive avant le retour. Le nouvel essai a réussi. Le générateur `node tests/supabase-stock-isolated.cjs` produit le SQL d’essai à vérifier et exécuter en un bloc sur le projet de test. Deux schémas sont créés dans une transaction annulée. Les utilisateurs et les lignes de vente sont fictifs. Le test utilise la fonction d’identité Supabase et des déclarations de session simulées par le propriétaire. Les tests de charge et de concurrence hébergés du tableau ont précédé le durcissement des accès. Les deux caisses et les huit ventes parallèles ont été rejouées après durcissement sur PostgreSQL local.

### Écritures par l’API de la pharmacie de test

Trois passages ont réussi, dont un après les dernières corrections des inventaires. Le test `tests/stock-postgrest.cjs` expose la fonction de test `run({origin, key, sql})`. L’adresse et la clé publique proviennent du projet de test vérifié. Le gestionnaire d’essai fournit une fonction SQL administrateur via la connexion MCP. Aucun secret d’administration n’est communiqué à l’application ou à Chrome.

- Chaque passage a utilisé deux comptes anonymes neufs, des schémas de test isolés et trois fonctions temporaires à noms aléatoires dans le schéma public. Ces fonctions contrôlaient les deux identités autorisées et leur fenêtre d’essai de dix minutes. Les deux caisses ont utilisé la bibliothèque Supabase du logiciel. Un relais local a dirigé les appels vers les fonctions d’essai et simulé la perte d’une réponse après confirmation serveur.
- L’appel sans session a renvoyé HTTP 401. La caisse B révoquée ne pouvait plus lire les produits et recevait HTTP 403 à l’écriture. Après réactivation, les deux caisses ont terminé le scénario. Le reçu rejoué était identique au premier. Le serveur et les clients ont retrouvé les soldes attendus.
- Les trois fonctions temporaires, les schémas, les sessions et les deux comptes propres à chaque passage ont été supprimés. Le contrôle à la fin de ces essais retrouvait 1 122 produits, 4 ventes, 1 057 mouvements, 74 097 unités et 509 soldes sans fiche. Aucun objet de ces essais n’est resté exposé.
- Ce protocole couvre les écritures et la lecture des soldes fictifs par API. La récupération d’un compte employé, les autres tables et les événements de temps réel ne passent pas tous par l’API dans ce test. La prévisualisation connectée aux tables cibles reste nécessaire avant le pilote.

### Défauts reproduits pendant la restauration

Sur des copies synthétiques, l’application acceptait un ticket ou une ligne de vente manquants, deux opérations portant la même clé de file, un solde plus récent ramené de 10 à 0 sans sortie, une opération sans son mouvement et un fichier modifié sur une caisse vide. L’ancien bouton des paramètres utilisait en outre un parcours distinct qui omettait les factures et la file. Rien n’établit qu’une restauration est à l’origine des références perdues le 26 juillet.

La commande des paramètres utilise maintenant le même export transactionnel que la sauvegarde automatique. Pour les nouvelles copies créées lorsque Web Crypto est disponible, le logiciel calcule une empreinte SHA-256 par blocs de 4 096 lignes et une empreinte d’ensemble. Cette vérification détecte une modification accidentelle. Elle ne certifie ni l’auteur ni l’origine du fichier. Les anciennes copies sans empreinte demeurent lisibles sous réserve des contrôles de cohérence. Sur une caisse vide, elles ne permettent pas toujours de détecter une disparition antérieure de lignes.

Les pièces des opérations en attente doivent être présentes et les identifiants de file uniques. Une variation d’un solde déjà présent sur le poste doit être justifiée par des mouvements qui relient les deux quantités. Une sortie de 4 sur un stock de 10 a ainsi restauré 6 en stock et en lots. La tentative de remplacement à zéro sans mouvement a été rejetée. Les contrôles utilisent une transaction locale unique pour vérifier et réinsérer les lignes. La sauvegarde de secours conserve un emplacement distinct de la dernière copie automatique.

**Incident reproduit au redémarrage.** Dans un essai de fermeture forcée, l’état témoin et la petite sauvegarde automatique venaient d’être écrits dans `localStorage`. Ils étaient absents à la réouverture. Une comparaison avec un témoin conservé dans le processus de test a montré que les sept tables de la caisse restaient intactes. Le programme écrit maintenant chaque sauvegarde automatique dans une transaction IndexedDB à durabilité stricte et attend sa validation. Il tente également de conserver les copies quotidiennes des petites bases. Une saturation simulée de `localStorage` n’a pas empêché la relecture de la sauvegarde IndexedDB. Un échec d’écriture durable déclenche un avertissement. L’export sur support distinct reste nécessaire.

**Projet et restauration.** Une sauvegarde ne peut pas réaffecter à un projet une vente déjà en attente sur une caisse locale. La restauration vérifie la pharmacie sous le verrou de la transaction et conserve la configuration actuelle complète du même projet, y compris après un changement de clé. Les essais couvrent aussi une ancienne caisse sans opération en file et le refus d’un changement de projet sur un profil déjà configuré.

### Sauvegarde chiffrée des 31 tables métier

La copie du 18 décembre à 19 h 00 UTC précède la création du registre. Le fichier `public-2026-12-18T19-00-54-355Z.dpapi` se trouve hors du dépôt dans le répertoire local OrdiveX, sous Backups et la référence du projet test. Il est lié au contexte Windows de ce poste. Son empreinte SHA-256 est `c4b2018340daa5fc1157a303624382ee381a7fd07b07fb024683ec02305b1925`. Cette protection ne dispense pas de préparer une sauvegarde indépendante du poste.

Le script `tests/stock-project-restore.cjs` cible le schéma examiné de cette pharmacie. La capture contrôle le projet et l’empreinte de la totalité du contenu à chaque lecture avant d’enregistrer le fichier. Les métadonnées comprennent les colonnes, les contraintes, les index, les deux séquences, les 80 règles et les privilèges des rôles applicatifs. Les comptes et sessions techniques Supabase, les paramètres du service, les fonctions externes et les fichiers Storage ne sont pas restaurés par cet outil. Le décompte des objets Storage était nul lors du contrôle. Les lignes de la table métier des utilisateurs sont incluses dans le fichier protégé.

La commande `node tests/stock-project-restore.cjs "<chemin du fichier.dpapi>"` reconstruit les 31 tables dans une base PostgreSQL 18 temporaire puis effectue un export pg_dump et une restauration pg_restore vers une seconde base. Les identités techniques y sont simulées. Les empreintes de chaque table concordent avec les 4 454 lignes de la source après chargement, après restauration et après les trois migrations sur les colonnes d’origine. Le test contrôle les droits avant et après la migration et annule les écritures de démonstration. Les serveurs temporaires sont arrêtés et leurs répertoires retirés à la fin du test.

Pour la sauvegarde gérée, le connecteur du projet ne donne pas accès à la liste ni à la restauration des sauvegardes du fournisseur. Utiliser une cible indépendante et vérifier la disponibilité d’un point antérieur à l’incident dans le tableau de bord. Consulter la [documentation Supabase des sauvegardes](https://supabase.com/docs/guides/platform/backups).

### Vérification de la pharmacie en ligne à 23 h 54 UTC

Une nouvelle copie chiffrée `public-2026-12-18T23-54-34-024Z.dpapi` a été créée à côté de celle de 19 h, sans la remplacer. Son empreinte SHA-256 est `2d64e23d6216d0ba31cbaee6f839ad9330b2d9b6bed636d96faf3ae8815a522e`. La copie couvre les 31 tables publiques. Le registre privé des postes, les comptes Supabase et les sessions techniques restent hors de son périmètre. La reconstruction locale, la restauration par pg_restore et les trois migrations simulées ont conservé les 4 482 lignes sur leurs colonnes d’origine.

| Mesure | Copie de 19 h 00 | Copie de 23 h 54 |
|---|---:|---:|
| Fiches | 1 122 | 1 122 |
| Tickets | 4 | 7 |
| Lignes de vente | 7 | 12 |
| Mouvements | 1 057 | 1 064 |
| Total des soldes | 74 097 | 74 094 |
| Quantités sans fiche | 37 028 | 37 028 |
| Quantités rattachées à une fiche | 37 069 | 37 066 |

**Une nouvelle rupture est justifiée.** La seule fiche qui est passée d’un solde positif à zéro avait une unité disponible au départ. Une ligne de vente débite cette unité, sans retour pour ce produit. Au total, trois nouveaux tickets comportent cinq lignes pour cinq unités vendues. Un retour approuvé documente deux unités réintégrées. Les sept mouvements correspondent aux références des pièces, aux produits et aux quantités signées. Le passage de 74 097 à 74 094 unités correspond à cette variation nette de −3. Les quatre soldes et les quatre lots modifiés concordent. Aucun ancien mouvement ni aucune fiche n’a disparu entre les copies. Les 509 soldes sans fiche sont inchangés. Ces relevés ne permettent pas d’attribuer les opérations à une caisse précise ni de contrôler les unités physiques en rayon.

Le script `node tests/stock-project-diff.cjs "<ancienne copie.dpapi>" "<nouvelle copie.dpapi>"` compare les deux captures hors ligne. Le rapprochement cible les ventes à la boîte et les retours approuvés sur les tickets de cet intervalle. Toute autre opération nécessite une analyse distincte. Le test `node tests/stock-project-diff.test.cjs` a accepté un scénario conforme et détecté dix scénarios en écart, dont un déplacement d’unités entre fiches qui conserve le total.

Le relevé en lecture seule `tests/supabase-stock-fingerprints.sql` contrôle onze tables du catalogue, du stock et des pièces. L’empreinte agrégée de la nouvelle copie restaurée est identique au relevé du serveur, soit `e09110b7b9e05d89e8cf1a7dfcf7086518b8a143cca3abdb93a84fe54f9ecd74`. L’essai local a détecté une variation d’une unité sans changement d’effectif, puis retrouvé le relevé initial après annulation. Pour valider une restauration gérée, comparer le relevé de référence et le relevé de la cible isolée au même point de sauvegarde et à schéma identique. Exiger `lecture_complete = true`, les mêmes effectifs et les mêmes empreintes pour chaque table. Vérifier séparément le registre privé et les reçus sur les projets migrés. Une évolution des données entre deux relevés exige d’abord un rapprochement des opérations.

### Inventaires et synchronisation

La copie restaurée a permis de reproduire deux refus. Un inventaire avec correction échouait sur la sécurité par ligne des tables d’inventaire. Un document sans correction était rejeté pour absence d’identifiant produit. Des colonnes nécessaires au détail du comptage étaient également absentes. L’activation prépare les tables manquantes des anciens schémas. La migration de stock complète les colonnes et autorise, sur les tables sans politique permissive, la lecture par les postes enregistrés et l’ajout par la transaction de stock. L’application récupère aussi les inventaires et leurs écarts lors de la synchronisation.

Les essais vérifient un comptage de 8 sur un solde de 10 avec écart de −2 et un inventaire enregistré sans ajustement, qui conserve 10. Chaque opération est présentée deux fois. Les pièces et les quantités sont vérifiées puis les écritures de ces scénarios sont annulées avant les tests de vente. Le résultat est confirmé sur la copie locale restaurée et sur les tables temporaires de Supabase.

### Rapprochement de l’export local du 18 décembre à 18 h 46

Le fichier de la caisse sans serveur a été contrôlé en lecture seule. Son empreinte correspond aux données exportées. Les 33 entrées totalisent 269 unités, dont 94 en achat et 175 en stock initial. Les six sorties représentent huit unités, toutes rattachées à une ligne de vente sur trois tickets. Le stock final est de 261 unités. Le total des lots physiques est également de 261.

Chaque produit avec solde possède une seule entrée dans l’historique conservé. En rejouant les quantités signées dans l’ordre chronologique depuis zéro, on retrouve les 39 soldes après mouvement et les 33 soldes finaux, produit par produit. Il s’agit d’un rapprochement complémentaire des 37 anciens mouvements dépourvus de solde de départ. Il ne garantit ni l’exhaustivité des opérations précédant l’export ni les quantités physiquement présentes en rayon.

| Article à zéro | Entrée du 17 décembre | Vendu le 17 décembre | Vendu le 18 décembre à 18 h 21 | Solde |
|---|---:|---:|---:|---:|
| Acure 80 mg/480 mg, boîte de 6 | 4 | 1 | 3 | 0 |
| Acure 40 mg/240 mg, flacon de 30 ml | 2 | 1 | 1 | 0 |
| Almax Forte 1,5 g, boîte de 30 | 1 | 1 | 0 | 0 |

Le ticket de 18 h 21 correspond aux deux derniers débits et aux quantités retirées des deux lots. Les deux autres fiches actives du filtre de rupture n’ont ni solde, ni lot, ni mouvement. Les quantités de ces fiches restent à établir sur place. Aucun ajustement ne découle de ce contrôle.

La commande `node tests/stock-restore.cjs <export.json> --local-sales` vérifie l’empreinte avant de préparer une copie filtrée pour un profil Chrome isolé. Ce mode est prévu pour une caisse sans serveur avec des ventes en attente. Il conserve les champs techniques des fiches, soldes, lots, mouvements, tickets, lignes de vente et opérations de stock. Les comptes, paramètres, données de patients et les 12 tâches de synchronisation déjà terminées restent hors de cet essai. Deux restaurations successives ont conservé 35 fiches, 33 soldes, 33 lots, 39 mouvements, trois tickets, six lignes de vente, une vente en attente et 261 unités. Une copie privée d’un solde positif a ensuite été rejetée sans modifier ces résultats.

### Restauration de l’export de la pharmacie du 14 décembre

L’unique export local identifié pour ce projet a été relu sur un profil Chrome jetable sans accès distant. Les quatre tables comprenaient 1 093 produits, 1 016 lignes de stock, 1 018 lots et 1 022 mouvements. La comparaison par identifiant et par champ d’origine a réussi, à l’exception des deux métadonnées de synchronisation locale normalisées et exclues de la comparaison. Après retrait d’un solde positif dans une copie, le logiciel a refusé la seconde restauration. La nouvelle comparaison a confirmé l’intégrité des quatre tables.

Cet export présentait déjà 509 soldes sans fiche pour 37 028 unités, 586 fiches actives sans stock initial et zéro rupture confirmée parmi les fiches actives. La fiche 313 y manquait déjà. Le premier contrôle en ligne du 17 décembre relevait une ligne de stock à zéro. Aucun export du projet antérieur à la rupture des liens n’a été identifié. Cette restauration partielle ne remplace ni un essai des autres données métier ni la restauration d’une sauvegarde gérée du projet. La commande `node tests/stock-restore.cjs <fichier.json> <URL-du-projet>` refuse un projet différent et les opérations de stock en attente.

### Rapprochement des anciens stocks

- Les 509 stocks correspondent à 510 entrées d’achat et 3 transferts de quantité nulle. Pour chacun des 509 identifiants, le solde, la somme des lots physiques et le total des mouvements concordent. Le problème observé porte sur le lien avec le catalogue.
- L’ancien identifiant **313** représente à lui seul **32 000 unités**. Une fiche actuelle possède également 32 000 unités. Les deux entrées datent du 26 juillet. Sans pièce justificative, ces valeurs identiques ne permettent pas de conclure qu’il s’agit du même produit. Réintégrer ces quantités sans preuve risquerait de compter le stock deux fois.
- Les dernières modifications des lignes sans fiche vont de 13 h 46 à 16 h 17 UTC le 26 juillet. Les 586 fiches sans stock portent des mises à jour de 16 h 29 à 16 h 30 UTC. Le journal consulté ne fournit pas de table de correspondance. Les 510 lots sans fiche n’ont aucun numéro exploitable.
- Les deux CSV du dépôt contiennent chacun 1 100 lignes, dont 508 à quantité positive, pour 5 002 unités. Les codes de 1 093 lignes figurent au catalogue actuel. Ces fichiers ne donnent pas de correspondance certaine avec les anciens identifiants. Un décalage arbitraire de 1 095 pointerait dans 297 cas vers un produit déjà doté de stock.
- Un CSV privé de rapprochement, conservé hors du dépôt, inventorie les 509 références par ordre décroissant de quantité. Les champs de validation sont vierges. Vérifier d’abord la ligne 313 avec le journal de réception, un ancien export identifiant les produits et le comptage physique. Aucune ligne n’a été réaffectée.

### Accès au projet de test

Le contrôle en lecture seule a porté sur les 31 tables publiques existantes. La sécurité par ligne y est activée. Le rôle `anon` dispose du privilège SELECT et le rôle `authenticated` du privilège TRUNCATE sur ces 31 tables. Sur les 12 tables examinées en détail, les privilèges et les règles permissives autorisent la lecture, l’ajout, la modification et la suppression pour ces deux rôles, sans restriction de ligne. Ces tables incluent le catalogue, les stocks, les patients et les comptes de l’application. Les 76 identités Supabase recensées sont anonymes. Ce sont des identités techniques et leur nombre ne permet pas de déduire le nombre de caisses. Les deux identités des essais précédents subsistent avec zéro session active lors du contrôle.

**Risque toujours présent sur le projet de test.** Les privilèges des tables métier sont restés inchangés. Ne pas y introduire de données réelles supplémentaires. Après activation, le registre limitera l’accès à des sessions de navigateur approuvées par l’administrateur de chaque pharmacie. Un identifiant représente une session persistante, sans preuve matérielle de l’identité du poste. Un changement de profil ou une perte de session peut exiger un nouvel enregistrement. Conserver les opérations locales et vérifier l’identité du nouveau poste avant toute autorisation.

Le registre ne permet pas l’auto-enregistrement. Un test en lecture seule avec une identité fictive a confirmé que la fonction de diagnostic renvoie sa propre identité et que ce poste inconnu ne voit aucune ligne du registre. L’accès au catalogue reste possible avant activation. Le conseiller de sécurité Supabase a signalé un avertissement supplémentaire sur les sessions anonymes après création du registre. Le rôle des utilisateurs anonymes connectés doit être pris en compte dans les contrôles d’accès. Les alertes antérieures concernant les politiques et la protection des mots de passe restent ouvertes.

Un poste approuvé conserve les permissions métier accordées à son rôle Supabase. Les permissions de l’interface ne suffisent pas à séparer les employés sur le serveur. Vérifier les politiques par fonction, notamment les comptes, les données de patients et les ressources humaines, avant utilisation avec des données réelles. Le paramètre transactionnel réduit les écritures directes accidentelles via l’API. Il ne protège pas contre une personne disposant d'un accès SQL direct. Garder le schéma privé hors des schémas exposés à l’API. Ne jamais distribuer de secret administrateur aux postes.

## Contrôler chaque caisse avant le pilote

Ouvrir **Paramètres → Cloud & Sync → Contrôler le stock de cette caisse**. Le diagnostic lit en une transaction le catalogue, les soldes, les lots, les mouvements, les paramètres et la file locale. Il fonctionne hors ligne, ne modifie pas ces tables et ne déclenche aucune synchronisation.

Chaque indicateur se déplie pour expliquer le calcul. Si la file affiche zéro mais que des lignes restent non confirmées, le détail distingue deux situations. La première regroupe les lignes marquées non synchronisées qui n’ont aucun numéro d’opération. Elles peuvent passer par l’ancien envoi ligne par ligne. La seconde regroupe les lignes portant un numéro d’opération introuvable dans la file de stock en attente. Vérifier les reçus du serveur et les copies avant toute régularisation. Le détail ventile les deux groupes entre fiches, soldes, lots et mouvements et compte les identifiants produit distincts. Aucune de ces valeurs ne prouve à elle seule une perte de stock.

### Relevé de la caisse locale du 18 décembre

La caisse indique qu’aucun projet Supabase n’est configuré. La file contient une vente à 18 h 21 min 29 s portant sur deux produits sans projet associé. Le diagnostic transmis par l’utilisateur donne les effectifs suivants.

| Type | Sans numéro | Opération introuvable | Liées à la vente | Total local |
|---|---:|---:|---:|---:|
| Fiches | 35 | 0 | 0 | 35 |
| Soldes | 31 | 0 | 2 | 33 |
| Lots | 31 | 0 | 2 | 33 |
| Mouvements | 37 | 0 | 2 | 39 |
| **Total de lignes** | **134** | **0** | **6** | **140** |

Le passage de 138 à 134 s’explique par les deux soldes et les deux lots désormais rattachés à la vente. Celle-ci ajoute deux mouvements. La quantité vendue ne peut pas être déduite du nombre de lignes. Les soldes, les lots et les derniers mouvements ne présentent aucun écart signalé. Sur les 39 mouvements, seuls deux comportent un solde de départ permettant de contrôler directement le calcul. Cette caisse ne permet pas de conclure sur les 509 soldes sans fiche de la pharmacie en ligne.

Un essai synthétique indépendant a reproduit les compteurs sur 35 produits. La vente fictive d’une unité de chacun de deux produits a fait passer le total de 330 à 328 unités. L’export et la restauration ont conservé un seul ticket et la file. Un second jeu fictif de 138 lignes a vérifié le cas distinct de deux liens vers des opérations absentes.

### Conduite à tenir selon le résultat

| Observation | Conduite à tenir |
|---|---|
| Aucune configuration Supabase et opérations locales | Exporter la copie sur un support distinct et garder le profil. Ne pas ressaisir les ventes, connecter ce stock à un nouveau projet ou forcer un envoi. |
| Projet déjà configuré et opérations en attente, suppressions ou lignes non confirmées | Conserver le profil et exporter une copie. Vérifier le bon projet, rétablir la connexion et contrôler les reçus. Ne pas changer de caisse avant rapprochement. |
| Opération liée à une autre pharmacie ou conflit | Suspendre la bascule. Vérifier le projet et l’identité du poste. Ne pas réaffecter ni effacer les opérations. |
| Références sans fiche, unités isolées, mouvements sans fiche ou lots absents | Exporter les références via la gestion des stocks. Comparer les justificatifs aux produits concernés et au comptage. |
| Quantité ou chaîne de mouvements incohérente | Vérifier l’arrivée de l’historique complet, comparer les identifiants, les quantités et les reçus sur le serveur. |
| Aucun écart local | Contrôler les autres caisses et les mesures SQL avant de conclure. La caisse ne voit ni les écritures non envoyées des autres postes ni les sauvegardes du fournisseur. |

L’essai de contrôle a compté les 106 opérations d’une file synthétique, y compris les six situées au-delà du premier lot d’envoi. Il a détecté une ancienne suppression, une mauvaise destination, un solde sans fiche de 23 unités, un mouvement contradictoire et un dernier mouvement absent. Les compteurs se recouvrent et ne doivent pas être additionnés.

Le test de l’application hors ligne comporte 19 contrôles réussis sur l’archive extraite, dont l’accès à l’icône sans réseau. Un premier appel du diagnostic depuis le script d’essai a échoué après la vérification des données car le module interne n’était pas exposé sur la fenêtre du navigateur. Le test a été corrigé pour utiliser la commande de l’écran des paramètres. Lors du dernier passage complet, le diagnostic a pris 4,81 s sur cette machine et n’a signalé aucun écart artificiel sur les 350 000 lignes. Les durées observées dépendent de la machine et du navigateur.

## Vérifier un signalement existant

1. Relever la pharmacie, le poste, la version, l'heure, le code et l'identifiant de la fiche. Conserver les sauvegardes de chaque poste avant toute manipulation.
2. Ouvrir **Gestion des Stocks → Vérifier les écarts**. Comparer total, rayon, réserve et lots bloqués ou rappelés. Contrôler la présence de fiches en double et compter physiquement les unités. Déplier le détail des références sans fiche et exporter la liste si nécessaire. Le tableau affiche au maximum 25 lignes et le CSV contient toutes les références. Ne jamais additionner les colonnes de solde et de lots.
3. Rechercher la dernière quantité confirmée et les mouvements suivants, y compris les annulations de réception, ajustements, inventaires et destructions. Comparer les identifiants de produit, lot, mouvement et document entre les postes et le serveur.
4. En cas de **Mouvement en attente**, rétablir le réseau puis vérifier la réception du mouvement. En cas de conflit persistant, conserver les deux versions pour rapprochement. Éviter les réimports, l'effacement des données du navigateur et la correction automatique par somme des lots.

## Archive du pilote et contrôle du navigateur

Le dépôt NCL publie la racine de la branche `main` sur GitHub Pages. L’accès GitHub interrogé donne un droit de lecture. La version publiée au dernier contrôle est 9.13.7. Aucun fichier du pilote n’a été poussé sur cette branche.

La commande `node tests/prepare-pilot.cjs` produit une archive statique locale. La liste des ressources provient du cache de l’application et des fichiers de démarrage. Le contrôle compare chaque ressource à sa source après extraction et vérifie les liens de la page principale. Le dossier de sortie comprend également une liste d’empreintes SHA-256. L’archive de prévisualisation du 18 décembre contient 58 fichiers. Elle exclut les scripts SQL, les CSV, les sauvegardes et les outils d’administration. Son empreinte est `bf488934df7d90ad9400c58fe269896554a7b72896919b7f37524c422688ae99`. La commande `node tests/stock-pwa.cjs "<dossier site extrait>"` vérifie la copie sur une origine locale temporaire, réseau du site coupé après installation du cache. Le test adapte le contrôle de l’adresse locale pour autoriser le service worker dans le profil jetable.

### Identification d’un ancien poste

La caisse isolée sur le port 9138 n’a pas de projet Supabase. L’identifiant affiché sous le nom de l’appareil dépend de caractéristiques du navigateur et peut être identique sur deux origines. Il ne suffit pas à autoriser un utilisateur Supabase. Conserver les onglets et leurs données séparés.

Pour une version 9.13.7 déjà connectée au projet de test, `tests/pilot-identify.cjs` prépare une vérification temporaire de quinze minutes. Une saisie volontaire du nom provisoire dans **Paramètres → Sécurité → Identité de cet appareil** rapproche l’identité de la session Supabase et l’identifiant technique de l’appareil dans un espace privé. Le contrôle intercepte uniquement la valeur de vérification et laisse passer les autres noms. Aucun jeton ni mot de passe n’est demandé. L’utilisateur rétablit le nom initial. Le responsable vérifie l’unicité, la date, le suffixe confirmé et l’existence d’une session valide avant d’enregistrer le poste. L’enregistrement et le retrait de la vérification précèdent toute activation des restrictions.

L’essai sur la copie restaurée a refusé les cas de collision, de demande expirée, de suffixe erroné et de tentative d’écriture directe dans la table de vérification. Une table temporaire Supabase a permis de vérifier deux tentatives identiques pour une seule observation, sans inscription automatique. Le contrôle doit être retiré à la fin de chaque tentative, même en l’absence de confirmation.

**Résultat du 18 décembre à 23 h 53 UTC.** Le signal ordinaire du poste et la première confirmation affichée par l’application étaient insuffisants. Le contrôle a ensuite reçu la valeur attendue pour un unique poste et une session active, avec le suffixe confirmé par l’utilisateur. Le registre contient une seule inscription active portant le libellé `QA-9.13.8`. Une lecture sous le rôle de ce poste renvoie `allowed = true` et `enforced = false`. Le signal suivant a confirmé la fin du nom temporaire. Les vérifications côté projet ont retrouvé zéro déclencheur, table ou fonction de contrôle temporaire et les 80 règles métier d’origine. L’origine de prévisualisation du pilote devra faire vérifier sa propre session.

## Contrôle technique avant et après la migration de chaque projet

Exécuter `tests/supabase-pilot-preflight.sql` en lecture seule sur la cible choisie. Le script vérifie les tables et colonnes qu’exigent les scénarios testés, les droits d’accès et la présence des fonctions. Il ne remplace ni le rapprochement du stock ni le contrôle du rôle de chaque utilisateur.

| Indicateur | Projet test en ligne | Copie restaurée après les trois migrations |
|---|---:|---:|
| Tables indispensables absentes | 0 | 0 |
| Colonnes contrôlées manquantes | 12 | 0 |
| Tables ou vues avec privilèges anonymes | 31 | 0 |
| Tables avec droit TRUNCATE pour authenticated | 31 | 0 |
| Tables sans filtre de poste | 31 | 0 |
| Registre installé | Oui | Oui |
| Fonction de stock présente et invocable par le rôle attendu | Non | Oui |

Les résultats de la colonne de droite concernent les bases d’essai détruites après contrôle. Chaque autre pharmacie possède son propre projet et doit faire l’objet de sa propre vérification.

## Conditions de mise en service

1. Réserver la pharmacie de test indiquée. Vérifier la portée réelle de la publication GitHub Pages avant tout envoi. Un site partagé distribuerait la nouvelle application à plusieurs pharmacies même si leurs bases sont distinctes.
2. Sauvegarder les caisses et le projet Supabase. Restaurer vers une cible isolée, comparer les effectifs et les empreintes de stock, lots, mouvements, tickets, lignes et reçus. Vérifier que chaque poste a fini de synchroniser la version précédente. Conserver les anciennes copies.
3. Exécuter `tests/supabase-stock-links.sql` en lecture seule. Documenter chaque stock sans fiche avec sa pièce de réception et un comptage. Suspendre le pilote si des rapprochements restent incertains. Sur la cible de test sauvegardée, suivre l’ordre des scripts ci-dessous. Ne pas lancer une installation complète sur une base existante.
4. Tester le client 9.13.8 sur une adresse de prévisualisation isolée et deux postes rattachés à la même base de test. Vérifier les rôles de caisse et magasinier, saisies rapides, factures, commandes, ventes, annulations, retours, saisies concurrentes, reprise après interruption, import et restauration. Exiger les soldes du tableau et des opérations sans doublon. Aucun mélange avec l’ancien client.
5. Pour le pilote surveillé, relever un point de départ avec `tests/supabase-stock-monitor.sql`, puis contrôler après chaque scénario et à la clôture. Examiner aussi les opérations en attente de chaque poste, la présence des tickets et les journaux API de Supabase. Les anciens stocks sans lot nécessitent une justification indépendante. Le serveur seul ne voit pas ce qui est resté sur une caisse hors ligne.
6. Arrêter au premier écart nouveau, solde inexpliqué, doublon, refus de connexion injustifié ou opération non rapprochée après reconnexion. Préserver les données des postes, suspendre les nouvelles écritures sur le périmètre concerné et rapprocher les reçus. Ne pas effacer le navigateur ni revenir à un ancien client qui ignore les opérations en attente. Ne généraliser qu’après vérification de la restauration et clôture sans anomalie.

## Ordre des migrations sur une cible de test isolée

1. Préparer une fenêtre sans écritures après confirmation de l’absence de lignes en retard, de suppressions en attente ou d’opérations en conflit sur tous les postes. Utiliser une prévisualisation isolée du client 9.13.8. Conserver le même profil pour les essais de la caisse.
2. Sur une nouvelle cible, appliquer `migration_acces_9_13_8.sql` pour créer le registre et la fonction de diagnostic. Ce registre est déjà présent sur la pharmacie test avec une inscription `QA-9.13.8`. Ne pas la dupliquer. Ce premier script laisse les droits des tables métier inchangés. Depuis l’écran de connexion en ligne de chaque caisse, utiliser **Vérifier l’accès de ce poste**. Contrôler sur place l’identifiant affiché. Un seul poste de test doit porter le libellé `QA-9.13.8`. Donner aux autres un libellé distinct.
3. Pour une nouvelle cible sans inscription QA, enregistrer les identifiants vérifiés depuis une session SQL administrateur du bon projet. Remplacer le marqueur de l’exemple avant exécution et confirmer la ligne retournée. Contrôler ensuite sur chaque poste que le diagnostic le reconnaît comme enregistré.

```sql
INSERT INTO ordivex_private.terminals(user_id, label)
VALUES ('<UUID vérifié sur la caisse de test>'::uuid, 'QA-9.13.8')
RETURNING label, enabled;
```

4. Appliquer `activation_acces_9_13_8.sql` après validation de la liste complète. Ce script peut bloquer l’accès des anciennes caisses. L’activation vérifie la présence d’au moins un poste autorisé. Seul le relevé des caisses permet de confirmer que toutes ont été enregistrées. Vérifier la lecture sur les postes approuvés et le refus sur un profil neuf.
5. Appliquer `migration_stock_9_13_8.sql`. L’envoi direct de lignes de catalogue, stock, lots et mouvements par les anciens clients est désormais refusé dans la configuration testée. Aucun client antérieur ne doit être encore actif. Lancer `tests/supabase-stock-check.sql` comme propriétaire sur la cible de test avec le poste QA enregistré. Ce test emprunte son identité uniquement dans la transaction d’essai. Conserver le ROLLBACK final.
6. Refaire les essais par l’API de la cible et surveiller les contrôles avant, pendant et après le pilote. Le retrait d’un poste peut se faire en passant son champ `enabled` à `false` dans le registre. Vérifier le refus d’accès distant et conserver les données locales pour rapprochement. En cas d’échec, maintenir les écritures suspendues et contrôler la restauration sur une autre cible avant toute bascule.

## Limites et choix à valider

- La réussite locale ne garantit pas une absence de perte lors d’une panne matérielle. Une copie conservée dans le navigateur reste exposée à la perte du poste. Un export sur support distinct et une restauration vérifiée restent nécessaires.
- Les opérations du nouveau registre passent par une transaction SQL. Une ancienne écriture séparée peut rester bloquée après activation. Un rejet bloque la file de la caisse jusqu’à résolution. Deux postes isolés peuvent vendre les mêmes dernières unités et nécessiter un rapprochement au retour du réseau.
- La première ouverture hors ligne exige une application déjà installée et un compte local valide ou récupérable. Les anciennes copies de comptes sans identifiant de pharmacie ne sont pas restaurées automatiquement. Le modèle existant conserve des informations de connexion localement. Protéger le poste et les exports. Une révocation distante ne peut être connue d’un poste déconnecté qu’après synchronisation.
- Le premier chargement d'un produit sans solde local ne permet pas de prouver à lui seul l’intégralité de son historique.
- La validation finale refuse les ventes qui dépasseraient le stock disponible, y compris si une ancienne option autorisait les quantités négatives. Les anciens tickets sans répartition fiable des lots peuvent nécessiter une vérification.
- Un import du catalogue est atomique par bloc et un CSV de stock par ligne. Après interruption, contrôler les lignes déjà enregistrées avant toute reprise. Un second import volontaire du même CSV de stock constitue une nouvelle entrée.
- Le correctif ne reconstitue pas de quantités historiques. Les conflits persistants nécessitent une analyse et une régularisation contrôlée. Aucun arbitrage automatique entre deux postes en désaccord n'est effectué.
