# Grafana privé sur Coolify

Service distinct du staging et de l’application ClinIA. Aucun domaine public, aucun port publié, aucun accès anonyme. La pile partage le réseau du conteneur `entree`. Seul NGINX écoute sur son interface réseau au port 8443. Les autres services écoutent sur la boucle locale du groupe de conteneurs. Le lecteur a un accès privilégié au socket Docker. Restreindre les droits de gestion de la pile et ne jamais exposer ce socket ou le lecteur.

## Préparation

Générer le manifeste sur le poste avec Python et PyYAML depuis la racine du dépôt. Donner à `bundle.py` le dossier de sortie vide, le nom du projet Docker Compose ClinIA relevé dans les labels puis le GID du socket Docker du serveur. Utiliser `--local` en troisième argument pour un essai isolé où les deux collecteurs sont exclus et où seul le port 13300 du poste est publié sur la boucle locale.

Transférer uniquement le dossier généré et `init.py` dans un nouveau répertoire privé `/data/clinia-observability` réservé à root. Exécuter `python3 init.py` une seule fois depuis celui-ci. Les secrets et les données restent sur le serveur. Ne jamais copier le contenu initialisé dans Git, les notes, les paramètres Coolify ou la conversation. Le manifeste `compose.yaml` seul est destiné au service Docker Compose de Coolify. Vérifier que Coolify conserve les modes réseau, ne génère aucun domaine ni route publique et ne modifie aucun montage. Ne pas déployer en cas de doute.

## Contrôles de santé

L’image de Loki ne contient aucun client HTTP. Sur le serveur Linux, vérifier que le paquet Ubuntu `busybox-static` fournit `/usr/bin/busybox` et que `file /usr/bin/busybox` indique une liaison statique. Vérifier aussi que `/usr/bin/busybox --list` contient `wget`. Compose monte ce seul fichier en lecture seule dans Loki. Pour un essai `--local`, placer une copie exécutable de ce binaire dans le dossier généré sous le nom `busybox` avant de démarrer la pile. Utiliser la même architecture que celle de l’image.

Docker exécute les sondes toutes les 30 secondes en régime normal. Le délai maximal par sonde est de 5 secondes. Après le démarrage, trois échecs consécutifs font passer le conteneur à `unhealthy`. Dans Coolify, ouvrir la ressource Grafana puis **General → Compose resources**.

| Conteneur | Vérification | Délai initial |
| --- | --- | --- |
| Docker Reader | Lecture de la liste des cibles Docker sur `/targets` | 30 s |
| Alloy | Santé des composants sur `/-/healthy` | 30 s |
| Loki | Disponibilité sur `/ready` | 90 s |
| Grafana | Réponse interne de `/api/health` | 90 s |
| Entree | Certificat TLS, routage NGINX et réponse de Grafana sur `/api/health` | 90 s |
| Identite | Métadonnées OpenID Connect du domaine `journaux` | 180 s |
| Comptes | PostgreSQL accepte les connexions TCP avec `pg_isready` | 30 s |

Les sondes ne déclenchent à elles seules ni notification ni redémarrage. Vérifier séparément l’arrivée de nouveaux journaux dans Loki et la connexion MFA.

## Alertes Slack en production

Le serveur Coolify surveille les sept conteneurs de la pile privée toutes les 30 minutes, y compris lorsque Grafana est arrêté. Le service systemd `clinia-grafana-alerts@UUID.service` utilise la même destination Slack que le rapport de santé ClinIA. Le 12 décembre 2026, ce rapport arrivait dans `#général`. systemd transmet le fichier privé existant `/root/clinia-backup-alert.env` via `LoadCredential`. Seule la variable `ALERT_WEBHOOK_URL` est lue. Aucune URL secrète, donnée clinique ou ligne de journal ne figure dans les alertes.

- Après le démarrage du serveur, la première vérification est prévue au bout d’une minute. Les suivantes ont lieu toutes les 30 minutes. Les sondes internes de Docker conservent leur fréquence de 30 secondes.
- Un état Docker `unhealthy` déclenche une alerte dès le prochain passage, soit jusqu’à 30 minutes après le changement d’état. Les autres anomalies (arrêt, conteneur disparu, démarrage prolongé, sonde manquante ou moteur Docker inaccessible) doivent être observées à deux passages, soit jusqu’à une heure avant notification. Un incident résolu entre deux passages peut passer inaperçu.
- Les nouvelles défaillances sont regroupées par passage. Un incident accepté par Slack reste silencieux jusqu’à une observation saine. Si Slack ne confirme pas la réception, le contrôle réessaie au passage suivant tant que la panne persiste. Les incidents sont conservés dans `/var/lib/clinia-grafana-alerts-UUID/incidents.json`.
- Le contrôle ne relance aucun conteneur. Une panne du serveur lui-même ou de sa connexion Internet nécessite une surveillance externe. L’absence d’alerte ne garantit pas que des journaux récents sont arrivés dans Loki.

### Vérification en production du 12 décembre 2026

Coolify affichait `Running (healthy)` pour les sept conteneurs. La minuterie active indiquait un intervalle de 30 minutes. À 11 h 10 (heure de Montréal), un message de test envoyé par le même webhook a été retrouvé dans `#général`. Sa réception sur téléphone a été confirmée. Les identifiants, les heures de démarrage et les compteurs de redémarrage des sept conteneurs sont restés identiques pendant cet envoi. Les pannes et les nouvelles tentatives ont été simulées hors ligne.

### Installation et vérification

Depuis ce dossier sur le serveur, définir `UUID` avec l’identifiant du service privé dans Coolify. Vérifier que le fichier de configuration Slack est détenu par root avec les droits 0600. Le test unitaire utilise un destinataire simulé.

```bash
python3 -B -m unittest -v test_monitor_grafana
unit="clinia-grafana-alerts@${UUID:?UUID Coolify requis}"
sudo install -m 0644 monitor_grafana.py /opt/clinia/scripts/monitor_grafana.py
sudo install -m 0644 clinia-grafana-alerts@.service clinia-grafana-alerts@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable "$unit.timer"
sudo systemctl restart "$unit.timer"
sudo systemctl list-timers "$unit.timer"
sudo journalctl -u "$unit.service" -n 12 --no-pager
```

Le résultat normal est `healthy=7`. En cas de `slack=retry` ou `monitor_error`, vérifier la connectivité sortante et la configuration du webhook sans afficher sa valeur. Pour suspendre cette surveillance, exécuter `sudo systemctl disable --now "$unit.timer"`. Réactiver la minuterie après l’intervention. Les contrôles Docker et le rapport quotidien ClinIA restent indépendants.

## Accès

1. Vérifier l’empreinte SHA-256 du certificat public `tls/site.crt` via SSH. Autoriser uniquement ce certificat serveur sur le poste. Il ne peut pas signer d’autres certificats. Il expire après 180 jours. Prévoir son remplacement et retirer l’ancienne approbation. La clé privée reste sur le serveur.
2. Relever l’adresse interne actuelle du conteneur NGINX de cette pile. Utiliser le tunnel SSH `-L 127.0.0.1:13300:IP_DU_CONTENEUR:8443` avec validation de la clé du serveur et arrêt en cas d’échec du transfert. Depuis WSL, la commande `bash infrastructure/logging/private/tunnel.sh utilisateur@serveur uuid-du-service` retrouve cette adresse et maintient le tunnel jusqu’à Ctrl+C. Utiliser l’UUID du service de supervision indiqué dans l’URL Coolify. Réouvrir le tunnel après un redémarrage ou si l’adresse change.
3. Ouvrir [Grafana privé](https://grafana-clinia.localhost:13300/) puis choisir ClinIA MFA. La connexion passe par `connexion-clinia.localhost` sur le même port. Le compte `observateur` est réservé à l’exploitation et ne donne que la lecture. L’inscription publique, la connexion locale Grafana et la connexion anonyme sont désactivées.
4. À la première connexion, récupérer le mot de passe temporaire dans un terminal SSH privé depuis `first-login`. Dans Mots de passe sur iPhone, créer une entrée distincte et scanner le nouveau QR. Valider les six chiffres puis choisir un mot de passe unique. Ne communiquer ni le QR, ni le mot de passe, ni le code. Après validation, retirer le fichier de première connexion et neutraliser le fichier d’import initial. Conserver les volumes de PostgreSQL et de Grafana. La perte de PostgreSQL impose une nouvelle inscription sécurisée.
5. Vérifier dans une nouvelle session que le mot de passe seul ne donne jamais accès aux journaux. Tester les URL du tableau et de la source Loki sans session, puis le rôle Viewer et les six sources après MFA. Ne pas confondre une session déjà ouverte avec une nouvelle authentification.

## Validation en environnement isolé

Le 12 décembre 2026, le test local a vérifié la création du code TOTP, le changement du mot de passe temporaire, une seconde connexion avec code obligatoire et les refus HTTP 401 sans session sur le profil, le tableau et les journaux. Après les deux facteurs, le compte Viewer a pu consulter le tableau et interroger Loki. Ce test ne vaut pas recette de production.

En cas de problème, arrêter uniquement le service de supervision et fermer le tunnel. Ne jamais désactiver le MFA pour diagnostiquer une panne. Conserver les volumes et surveiller la mémoire du serveur. Le délai de rétention du [guide de staging](../../../docs/staging-logging.md) est repris à titre provisoire. Le contrôle de collecte de staging avec accès anonyme ne s’applique pas à cette pile privée.
