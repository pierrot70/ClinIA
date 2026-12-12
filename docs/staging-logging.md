# Journaux techniques de ClinIA en staging

## Décision du 12 décembre 2026

Le [tableau de bord Grafana local](http://127.0.0.1:3300/d/clinia-staging/clinia-c2b7-journaux-de-staging) regroupe les événements techniques dans Loki. Le volume Docker `clinia-logs_journal` reste sur le poste après la reconstruction des conteneurs. Une perte du disque ou la suppression du volume entraîne la perte des journaux.

Le plafond provisoire de trois mois correspond à **90 jours de consultation au maximum**. Loki commence la purge à 89 jours, refuse les entrées plus anciennes à l’ingestion et prévoit deux heures de délai après marquage. La [suppression par le compacteur](https://grafana.com/docs/loki/latest/operations/storage/retention/) est asynchrone. La marge d’un jour ne garantit pas l’effacement physique à heure fixe si le poste est éteint ou si le compacteur échoue. Surveiller l’espace disque, les erreurs du compacteur et l’âge des données. Cette politique concerne la copie centralisée. La rotation des sorties brutes Docker, les audits applicatifs et les sauvegardes restent indépendants.

En production, le [service privé sur Coolify](../infrastructure/logging/private/README.md) applique provisoirement le même plafond de 90 jours. La connexion passe par un tunnel SSH et exige le MFA. Ce test ne permet pas d’établir la cause de l’incident MongoDB signalé le 22 novembre, ni de conclure à un défaut d’alerte.

## Périmètre

| Source | Champs conservés |
| --- | --- |
| Frontend NGINX local sur le port 5180 | Méthode et statut HTTP ou niveau d’erreur |
| API `backend` et `backend-replica` | Événements autorisés de démarrage, de connexion MongoDB et d’erreur |
| MongoDB `mongo-rs-1` à `mongo-rs-3` | Gravité, composant et identifiant numérique du type de message |

Alloy reconstruit les lignes avec les seuls champs acceptés, l’heure Docker, le service et l’environnement. Les lignes inconnues sont écartées. Les URL demandées, coordonnées, secrets, attributs MongoDB et messages libres ne font pas partie du format. Les événements de test portent l’étiquette `environment="drill"` et restent hors du tableau de staging.

Le serveur Vite du poste sur le port 5174 et la console JavaScript du navigateur sont exclus. Le premier démarrage du lecteur sans position de reprise demande les 30 dernières minutes disponibles. La collecte ne reconstitue pas l’historique de conteneurs déjà supprimés. Vérifier l’arrivée des événements avant une reconstruction.

## Démarrage et vérification

Depuis la racine du dépôt sous Linux ou WSL avec Docker Compose, démarrer au préalable le staging sur le réseau `clinia_mongo_rs_default` et préparer le build `frontend/dist`. Vérifier le groupe du socket Docker avant le démarrage.

```bash
export DOCKER_GID="$(stat -c %g /var/run/docker.sock)"
docker compose -f infrastructure/logging/compose.yaml up -d
docker compose -f infrastructure/logging/compose.yaml ps
env -i PATH="$PATH" CHECK_CONTAINERS=false CHECK_LOGGING=true ALERT_ORIGIN=STAGING bash scripts/production-health-check.sh
```

La sonde attend `OK logging probe=frontend_to_loki` après une requête HEAD sur la disponibilité de l’API. Le tableau affiche les six dernières heures par défaut. Une API silencieuse peut laisser un panneau vide. Contrôler aussi la découverte des services et les journaux du collecteur si une source manque.

Le lecteur est le seul service de cette pile qui monte le socket Docker. Cet accès reste privilégié même avec un montage en lecture seule. Le lecteur filtre les projets, les services et les opérations. Ne pas exposer le socket, le lecteur, Loki ou Grafana sur Internet. Grafana autorise la consultation anonyme sur la boucle locale de ce poste de staging. Prévoir une authentification et des accès nominatifs avant tout partage.

Pour arrêter la pile en conservant les données, utiliser `docker compose -f infrastructure/logging/compose.yaml down`. Ne pas ajouter `-v` ni purger les volumes.

## Alertes

L’équipe d’exploitation ClinIA de garde est destinataire des défaillances de collecte via le canal Slack opérationnel configuré par `ALERT_WEBHOOK_URL`. Les routes MongoDB dégradé et incident restent distinctes via `MONGO_DEGRADED_WEBHOOK_URL` et `MONGO_INCIDENT_WEBHOOK_URL`. Confirmer les membres de garde avant activation réelle.

Le contrôle de collecte est optionnel via `CHECK_LOGGING=true`. Une erreur de la sonde frontend ou l’absence de la nouvelle trace dans Grafana produit `CRITICAL logging`. Il ne surveille pas séparément le silence de chaque source. En staging, la commande ci-dessus vide les variables de notification. Aucun envoi réel ni nouvel horaire de production n’est activé.

## Validation

Relancer `python3 scripts/test-staging-logging.py` avec la pile active et les images présentes localement. Le test interrompt brièvement la consultation et la collecte pendant la reconstruction des quatre services de journalisation. Il ne redémarre ni les API ClinIA ni le replica set.

Le 12 décembre 2026, les trois sources fictives avec le pilote Docker `local` ont été supprimées. Les trois événements initiaux restaient lisibles via Grafana après reconstruction du lecteur, d’Alloy, de Loki et de Grafana. Trois événements supplémentaires avec le pilote `json-file` ont porté le total à six. La valeur sentinelle sensible et les lignes libres étaient absentes. La sonde saine a réussi et une panne simulée a produit exactement un message au format Slack vers le récepteur local. La rétention a été vérifiée dans la configuration active, sans attendre 90 jours.
