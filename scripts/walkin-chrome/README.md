# Les 12 scénarios WalkIn dans Chrome

Depuis Codex, demander « Relance la passe WalkIn sauvegardée dans
`scripts/walkin-chrome/README.md` ». Ce dossier contient la matrice,
les actions Chrome et les commandes MongoDB. La passe vise la production
de ClinIA avec le compte de test `receptioncool1`, dans la clinique
fictive isolée. Elle utilise la session Chrome normale du compte.

Les scénarios 1 à 6 utilisent des dossiers existants. Les scénarios 7 à 12
reprennent les mêmes six ordres avec des patients absents de MongoDB au départ.

| Existant | Nouveau | Ordre des corrections |
| --- | --- | --- |
| 1 | 7 | Appel → SMS → courriel |
| 2 | 8 | Appel → courriel → SMS |
| 3 | 9 | SMS → appel → courriel |
| 4 | 10 | SMS → courriel → appel |
| 5 | 11 | Courriel → appel → SMS |
| 6 | 12 | Courriel → SMS → appel |

## Noms des entités fictives

En staging et en production, utiliser `type_lettre_sha8` pour le nom affiché
de chaque nouvelle entité fictive. Écrire le type en minuscules. La lettre
majuscule (A, B, C…) distingue les entités d’un même type. Garder la même
lettre pour la même entité tout au long du parcours. Le suffixe `sha8`
correspond aux huit premiers caractères du SHA Git de la version applicative testée.

| Entité fictive | Exemple pour la version `66d82c09` |
| --- | --- |
| Patient | `patient_A_66d82c09` |
| Patient sans rendez-vous (WalkIn) | `walkin_A_66d82c09` |
| IPS | `ips_A_66d82c09` |
| Urgentologue | `urgentologue_A_66d82c09` |
| Clinique | `clinique_A_66d82c09` |

Par exemple, si `walkin_A_66d82c09` passe de `clinique_A_66d82c09` à
`clinique_C_66d82c09`, son nom affiché reste `walkin_A_66d82c09` dans les deux cliniques.

Dans la passe Chrome, les scénarios 1 à 6 utilisent `patient_A` à `patient_F`
et les scénarios 7 à 12 utilisent `walkin_A` à `walkin_F`. Le script ajoute le
suffixe de l’image applicative au début de la passe. Le formulaire conserve
`Essai` comme prénom et affiche l’identifiant complet dans le champ **Nom**.
Deux passes sur la même version réutilisent les mêmes noms. Le numéro
d’assurance maladie fictif et les courriels distinguent leurs dossiers.

## Déploiement de la production

Le 13 décembre 2026, ClinIA a été déployé manuellement sur Coolify avec le
commit `32344c01e138112d92da5fd6b365ef8b03b1458c` (`32344c0`).
La route `/api/health/ready` a confirmé ce SHA et le statut `ok` avant les
tests de retard à Mascouche.

Le 6 décembre 2026, `562816c` reste épinglé en production sur Coolify.
Les trois commits suivants sur `coolify` modifient uniquement le guide WalkIn.

- `ae0b9b2` consigne le maintien de la session et de la clinique active de Mascouche après actualisation en production.
- `1ba1b39` consigne le test PC–iPhone avec `reception3` en staging.
- `105f3c3` consigne le test PC–iPhone avec `receptioncool1` en production.

Aucun déploiement manuel n’est nécessaire pour ces trois commits documentaires.

Les déploiements ClinIA sur Coolify sont manuels. Le 29 novembre 2026, la
décision est de garder `4cded3ec` épinglé en production. Les deux commits
suivants sur `coolify` sont uniquement documentaires. Aucun déploiement
manuel n’est nécessaire pour ces deux commits.

- `ce7d622` consigne le test WalkIn en production sur `4cded3ec`, avec
  l’audit `NOT_FOUND` et la distance affichée à 28,5 km.
- `d08a828` consigne le test du CI ciblé WalkIn et le nettoyage MongoDB
  dans le [guide CI](../../docs/ci-documentation.md).

Au 21 novembre 2026, la
production est épinglée sur `46f8a98b33e4820294f9d75b1ca8136751da21d5`
(`46f8a98`).

Les quatre commits suivants sur `coolify`, ajoutés depuis `46f8a98`,
concernent la documentation et le CI.

| Commit | Changement |
| --- | --- |
| `b443f48` | Rapport WalkIn 12/12 sur `46f8a98` et mise à jour du guide |
| `9800d52` | Classification des pushes documentaires sur une nouvelle branche et tests CI |
| `f7f4cf1` | Consignation du test GitHub avec un changement uniquement Markdown |
| `042ab6f` | Consignation du test GitHub mixte, avec code et Markdown |

La décision du 21 novembre 2026 est de conserver `46f8a98` épinglé en production.
Aucun déploiement manuel n’est nécessaire pour ces quatre commits.

Sur `coolify`, les trois commits qui suivent `d143779` sont uniquement
documentaires. `f954edf` consigne le résultat de la passe WalkIn, `93dae58`
documente le déploiement manuel et `b39fe83` ajoute la checklist. Aucun
déploiement applicatif n’était nécessaire pour ces trois commits.

### Checklist du prochain déploiement applicatif

- [ ] Confirmer que le CI a réussi sur `coolify` pour le commit applicatif et
  copier son SHA complet.
- [ ] Dans Coolify, noter le SHA actuellement épinglé comme point de retour.
- [ ] Remplacer le SHA épinglé par celui du commit validé, enregistrer et vérifier
  la valeur affichée.
- [ ] Lancer le déploiement manuellement. Attendre le statut **Finished**, puis
  vérifier que `/api/health/ready` renvoie `ok` avec le nouveau SHA.
- [ ] Mettre à jour le SHA dans ce guide.
- [ ] Après environ cinq déploiements applicatifs depuis la dernière passe
  complète, relancer manuellement les 12 scénarios WalkIn sur demande, sans
  pause ajoutée et avec arrêt au premier échec. Dernière passe complète le
  21 novembre 2026 sur `46f8a98`, avec 12 scénarios réussis sur 12.
  Le [rapport de cette passe](../../docs/production-validation-walkin-20261121-46f8a98.md)
  sert de référence pour les prochaines relances.

## Lancer la passe

Lancer les commandes depuis `scripts/walkin-chrome`, avec Node.js. Sous
Windows, le lanceur utilise WSL Ubuntu pour SSH. Sous Linux ou WSL, il
utilise le client SSH local. L’accès SSH doit déjà permettre d’exécuter
Docker sur l’hôte Coolify avec une clé d’hôte connue.

Au premier lancement depuis un nouveau clone, copier
[`cible.example.json`](cible.example.json) vers `cible.local` et renseigner
l’alias ou la destination SSH, le nom du projet Docker Compose, les
identifiants MongoDB de la clinique fictive et du compte de test, ainsi
que ses deux affectations habituelles dans l’ordre enregistré en base.
Le fichier local est ignoré par Git. Se connecter à ClinIA dans Chrome avec
`receptioncool1` avant la préparation.

1. Facultatif, `node passe.mjs liste` affiche la matrice. La commande
   `node passe.mjs controler` vérifie en lecture seule les prérequis MongoDB.
2. `node passe.mjs preparer` crée six dossiers fictifs et affecte
   temporairement le compte à la clinique de test. Recharger l’onglet
   WalkIn après cette étape. La commande refuse d’écraser l’état d’une
   passe précédente.
3. Dans la session Chrome de Codex, importer [`chrome.mjs`](chrome.mjs)
   avec `pathToFileURL` de `node:url` et appeler `selectTestClinic(tab)`
   avec l’onglet Chrome. Si le dépôt est dans WSL, utiliser le chemin
   Windows du fichier (`wslpath -w`). L’interface ClinIA doit être en
   français.
4. Pour chaque numéro de 1 à 12, lire le scénario avec
   `node passe.mjs scenario N`, puis passer le JSON retourné à
   `runScenario(tab, fixture)` dans **un seul appel Chrome**. Chaque
   scénario commence par trois valeurs invalides. Le script soumet,
   vérifie le refus, corrige un champ et recommence jusqu’à la confirmation.
   Les clics s’enchaînent sans pause ajoutée, y compris lorsque l’erreur
   est affichée.
5. Après la confirmation Chrome, exécuter `node passe.mjs verifier N`.
   MongoDB doit retrouver les trois valeurs attendues dans un seul dossier,
   une seule inscription liée et le mode de rappel attendu. Pour un dossier
   existant, son identifiant doit correspondre à celui relevé au départ.
   Passer au scénario suivant seulement si les deux contrôles ont réussi.
   Cette cadence groupe les trois refus dans Chrome et contrôle MongoDB
   après la confirmation, sans lecture intermédiaire ni pause sur l’erreur.
6. Arrêter la passe au premier échec Chrome ou MongoDB. Relever le numéro
   du scénario, l’étape et le message affiché. À la fin, `completed: true`
   indique que les 12 scénarios ont été vérifiés.
7. Exécuter `node passe.mjs nettoyer` pour retirer les données fictives,
   rétablir les affectations du compte et vérifier le nettoyage. Après
   un délai d’attente pendant un enregistrement, confirmer que la requête
   est terminée avant de nettoyer.

Conserver `passe-en-cours.json` si le nettoyage échoue ou si la préparation
s’interrompt après le contrôle initial. Il contient les références
nécessaires à la reprise du nettoyage. Les journaux d’audit restent en place.

## Historique des validations en staging

### 6 décembre 2026 · Sessions simultanées sur PC et iPhone

Le compte de test `reception3` était connecté en même temps dans Chrome sur
le PC et dans Safari sur l’iPhone. Une première actualisation de Chrome a
conservé la session du PC. Après avoir actualisé Safari, le testeur a confirmé
que le compte était toujours connecté sur l’iPhone. Une dernière actualisation
de Chrome a affiché de nouveau la page « Walk-in arrival », le compte
`reception3`, le rôle `RECEPTION` et la clinique active **GMF Mascouche**.
**Test réussi.** Les deux sessions sont restées ouvertes sans nouvelle connexion.

Après le test, le relais HTTPS privé Tailscale et le frontal temporaire de
l’iPhone ont été retirés, et la configuration d’origine de l’API a été rétablie.
Le lien de l’iPhone ne répondait plus. Sur le PC, l’API locale de staging
répondait toujours avec le statut `ok` et MongoDB connecté.

## Historique des validations en production

### 13 décembre 2026 · Patients en retard à Mascouche · `32344c0`

**Tests réussis** dans Chrome sur `clinique-ai.ca` au GMF Clinique Médicale
Mascouche. Les heures sont celles de Montréal. Pour ces essais, le suffixe
`d804cc5f` identifie les cinq dossiers fictifs de A à E. Il diffère du SHA
de la version testée.

**A passe après les patients ponctuels.** Avec le compte médecin `test1`,
le testeur a cliqué sur « Arrivé en retard » pour A, attendu à 9 h et arrivé
à 9 h 55. Aucun créneau n’était libre après C. ClinIA a placé A en « Fin de journée »
sans lui attribuer d’heure. Après actualisation, Chrome affichait
toujours **B à 11 h, C à 16 h, puis A**. MongoDB a confirmé que les
rendez-vous de B et C étaient inchangés.

**Dernier patient en retard.** Pour ces deux essais, le testeur a d’abord
avancé les rendez-vous fictifs de B et C à 9 h 15 et 9 h 30. D, puis E, ont
successivement occupé le dernier rendez-vous à heure fixe. Après chaque
signalement, ClinIA a affiché « Dernier patient en retard · Décision du médecin ».

| Patient | Heure prévue | Arrivée | Choix de `test1` | Résultat dans Chrome |
| --- | --- | --- | --- | --- |
| D | 9 h 45 | 9 h 57 | Recevoir le patient | « Reçu malgré le retard » après actualisation. Le rendez-vous est maintenu et « Compléter » est disponible. |
| E | 10 h | 10 h 01 | Patient absent | « Patient absent ». Le rendez-vous est clôturé et aucune action ne reste disponible sur la ligne. |

**E perd sa priorité au moment où le médecin confirme l’absence.** Après
le signalement du retard, MongoDB montrait encore l’inscription de E
avec sa date de consentement d’origine. Le rendez-vous masquait E dans les
rappels. La confirmation de l’absence a supprimé l’inscription. E devra se
réinscrire pour obtenir une nouvelle place.

Avec le créneau WalkIn temporaire de `test1` à 11 h 30, `receptioncool1`
a actualisé « Patients à rappeler » à Mascouche. Chrome affichait le créneau
disponible et « Aucun patient à rappeler dans cette clinique. » **E n’est
pas revenu dans les rappels.** L’autre inscription de Mascouche restait
masquée par un rendez-vous planifié. Le créneau de 11 h 30 a
été retiré après vérification qu’il était toujours libre.

**Nettoyage vérifié dans MongoDB.** La transaction a supprimé les cinq
dossiers fictifs, leurs cinq rendez-vous et les cinq compteurs de réservation.
Il ne restait aucune inscription pour A à E. Les empreintes SHA-256 comparées
avant et après le nettoyage ont confirmé que les **18 audits des essais sont
intacts** (17 écritures, dont l’ajout et le retrait du créneau, et une
consultation des rappels). Les 15 suppressions ont chacune produit une
trace d’audit supplémentaire.

### 6 décembre 2026 · Session RECEPTION après actualisation dans Chrome · `562816c`

Sur `clinique-ai.ca`, le compte de test `receptioncool1` s’est connecté dans
Chrome. La page « Walk-in arrival » affichait le compte, le rôle `RECEPTION`
et le choix de clinique. Après actualisation du même onglet, la page affichait
de nouveau ces trois éléments sans demander de reconnexion.

Lors d’un second essai avec **GMF Clinique Médicale Mascouche** comme clinique
active, Chrome affichait encore cette clinique, le compte `receptioncool1`
et le rôle `RECEPTION` après l’actualisation de la page « Walk-in arrival ».
**Test réussi.**

### 6 décembre 2026 · Sessions simultanées dans Chrome et Safari · `562816c`

Sur `clinique-ai.ca`, le compte `receptioncool1` était connecté simultanément
dans Chrome sur le PC et dans Safari sur l’iPhone. Après une première
actualisation de Chrome, la page WalkIn affichait toujours le compte et le rôle
`RECEPTION`. Le testeur a ensuite actualisé Safari et confirmé que la session
restait ouverte sur l’iPhone. Une dernière actualisation de Chrome a de nouveau
affiché `receptioncool1` et `RECEPTION` sur la page WalkIn. **Test réussi.**
Aucun des deux appareils n’a demandé de reconnexion.

### 5 décembre 2026 · Rappels à Mascouche après un report ou une absence · `a3b54de`

Deux tests réussis en production dans Chrome au GMF Clinique Médicale Mascouche.
Le médecin de test `test1` a modifié les rendez-vous et `receptioncool1` a
vérifié « Patients à rappeler ». Les heures indiquées sont celles de Montréal.

**Report, puis annulation pour urgence clinique.** Le médecin a reporté le
rendez-vous de A du 5 décembre à 8 h 15 au 7 décembre à 11 h 15. Après
actualisation, la réception voyait **B seulement**. Le médecin a ensuite annulé
le rendez-vous reporté avec le motif « Urgence clinique ». Après une nouvelle
actualisation, la réception voyait **A en premier, puis B**. MongoDB a confirmé
que les identifiants d’inscription et les dates de consentement des deux
patients étaient inchangés. A avait donc retrouvé sa priorité d’origine.

Le nettoyage a retiré les deux dossiers fictifs, leurs inscriptions, les deux
rendez-vous et les deux créneaux de test. Une relecture de MongoDB a confirmé
que l’inscription préexistante à Mascouche et les **trois audits d’écriture**
du test étaient conservés.

**« Patient absent » avant et après l’heure.** Pour un autre patient fictif A,
le bouton était désactivé avant le rendez-vous du 5 décembre à 12 h 05.
Chrome affichait « Absence possible à partir de l’heure du rendez-vous. »
Le rendez-vous restait planifié et MongoDB confirmait que l’inscription
existait toujours. À 12 h 05, le bouton est devenu actif sans actualisation.
Le clic du médecin a fait passer le statut à « Patient absent ». Avec un
créneau WalkIn libre le 7 décembre à 11 h 30, la réception voyait le créneau
et le message « No patients to contact at this clinic. ». **A n’était pas
revenu dans les rappels.** MongoDB a confirmé qu’il ne restait aucune
inscription pour ce patient.

Le créneau de 11 h 30 était toujours libre et a été retiré. Après nettoyage,
MongoDB a confirmé qu’il ne restait ni dossier, ni rendez-vous, ni inscription
pour ce patient fictif. Les **deux audits d’écriture** étaient conservés,
l’un pour le changement de statut, l’autre pour le retrait de l’inscription.

### 22 novembre 2026 · Recherche sans résultat et distance proposée · `4cded3ec`

Test réussi en production dans Chrome avec le compte de test RECEPTION, depuis
le Département de médecine familiale de St Mary’s.

- **Recherche.** Pour un numéro fictif sans correspondance, ClinIA a ouvert
  « Nouveau patient ». MongoDB a confirmé qu’aucun dossier patient n’a été créé.
- **Audit.** MongoDB a enregistré un seul événement `RECEPTION_RAMQ_LOOKUP`
  avec le résultat `NOT_FOUND` et `patientId: null`. Le numéro recherché
  ne figurait pas dans l’événement.
- **Distance.** Après l’ajout d’un créneau temporaire à l’IPS de test à GMF
  Clinique Médicale Mascouche, RECEPTION a actualisé les disponibilités.
  Chrome a affiché « À environ 28,5 km de la clinique actuelle, à vol d’oiseau. »
  pour une distance calculée de 28,54696 km.
- **Nettoyage.** Le créneau temporaire a été retiré. La vérification finale
  a confirmé que l’horaire de l’IPS était identique à son état initial et que
  l’événement d’audit était conservé.

### 22 novembre 2026 · Retrait de la liste d’attente de la clinique active · `66d82c0`

Test réussi en production dans Chrome avec le compte RECEPTION et un patient
fictif. Le patient était inscrit aux cliniques A et B. Une première tentative
à C a été refusée, la limite de deux cliniques étant atteinte. Après avoir
confirmé le retrait dans la clinique active A, RECEPTION a repris le même
dossier à C et l’inscription a réussi.

MongoDB a confirmé un seul dossier patient et exactement deux inscriptions,
à B et à C. L’inscription à B avait conservé son identifiant et son horodatage
d’origine. Les affectations habituelles du compte RECEPTION ont été rétablies.

Le nettoyage a supprimé en une transaction le dossier fictif et les deux
inscriptions restantes. Une seconde lecture de MongoDB a confirmé **0 dossier
et 0 inscription** pour ce patient. L’empreinte des **9 audits** était identique
avant et après le nettoyage. Les 5 audits patient couvrent la création du
dossier et quatre recherches. Les 4 audits d’écriture retracent les inscriptions
à A, B et C ainsi que le retrait de A.

### Passes complètes des 12 scénarios

- [21 novembre 2026 · `46f8a98` · 12 scénarios sur 12](../../docs/production-validation-walkin-20261121-46f8a98.md)
- [15 novembre 2026 · `d143779` · 12 scénarios sur 12](../../docs/production-validation-walkin-20261115-d143779.md)
