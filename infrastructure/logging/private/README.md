# Grafana privé sur Coolify

Service distinct du staging et de l’application ClinIA. Aucun domaine public, aucun port publié, aucun accès anonyme. La pile partage le réseau du conteneur `entree`. Seul NGINX écoute sur son interface réseau au port 8443. Les autres services écoutent sur la boucle locale du groupe de conteneurs. Le lecteur a un accès privilégié au socket Docker. Restreindre les droits de gestion de la pile et ne jamais exposer ce socket ou le lecteur.

## Préparation

Générer le manifeste sur le poste avec Python et PyYAML depuis la racine du dépôt. Donner à `bundle.py` le dossier de sortie vide, le nom du projet Docker Compose ClinIA relevé dans les labels puis le GID du socket Docker du serveur. Utiliser `--local` en troisième argument pour un essai isolé où les deux collecteurs sont exclus et où seul le port 13300 du poste est publié sur la boucle locale.

Transférer uniquement le dossier généré et `init.py` dans un nouveau répertoire privé `/data/clinia-observability` réservé à root. Exécuter `python3 init.py` une seule fois depuis celui-ci. Les secrets et les données restent sur le serveur. Ne jamais copier le contenu initialisé dans Git, les notes, les paramètres Coolify ou la conversation. Le manifeste `compose.yaml` seul est destiné au service Docker Compose de Coolify. Vérifier que Coolify conserve les modes réseau, ne génère aucun domaine ni route publique et ne modifie aucun montage. Ne pas déployer en cas de doute.

## Accès

1. Vérifier l’empreinte SHA-256 du certificat public `tls/site.crt` via SSH. Autoriser uniquement ce certificat serveur sur le poste. Il ne peut pas signer d’autres certificats. Il expire après 180 jours. Prévoir son remplacement et retirer l’ancienne approbation. La clé privée reste sur le serveur.
2. Relever l’adresse interne actuelle du conteneur NGINX de cette pile. Utiliser le tunnel SSH `-L 127.0.0.1:13300:IP_DU_CONTENEUR:8443` avec validation de la clé du serveur et arrêt en cas d’échec du transfert. Depuis WSL, la commande `bash infrastructure/logging/private/tunnel.sh utilisateur@serveur uuid-du-service` retrouve cette adresse et maintient le tunnel jusqu’à Ctrl+C. Utiliser l’UUID du service de supervision indiqué dans l’URL Coolify. Réouvrir le tunnel après un redémarrage ou si l’adresse change.
3. Ouvrir [Grafana privé](https://grafana-clinia.localhost:13300/) puis choisir ClinIA MFA. La connexion passe par `connexion-clinia.localhost` sur le même port. Le compte `observateur` est réservé à l’exploitation et ne donne que la lecture. L’inscription publique, la connexion locale Grafana et la connexion anonyme sont désactivées.
4. À la première connexion, récupérer le mot de passe temporaire dans un terminal SSH privé depuis `first-login`. Dans Mots de passe sur iPhone, créer une entrée distincte et scanner le nouveau QR. Valider les six chiffres puis choisir un mot de passe unique. Ne communiquer ni le QR, ni le mot de passe, ni le code. Après validation, retirer le fichier de première connexion et neutraliser le fichier d’import initial. Conserver les volumes de PostgreSQL et de Grafana. La perte de PostgreSQL impose une nouvelle inscription sécurisée.
5. Vérifier dans une nouvelle session que le mot de passe seul ne donne jamais accès aux journaux. Tester les URL du tableau et de la source Loki sans session, puis le rôle Viewer et les six sources après MFA. Ne pas confondre une session déjà ouverte avec une nouvelle authentification.

## Validation en environnement isolé

Le 12 décembre 2026, le test local a vérifié la création du code TOTP, le changement du mot de passe temporaire, une seconde connexion avec code obligatoire et les refus HTTP 401 sans session sur le profil, le tableau et les journaux. Après les deux facteurs, le compte Viewer a pu consulter le tableau et interroger Loki. Ce test ne vaut pas recette de production.

En cas de problème, arrêter uniquement le service de supervision et fermer le tunnel. Ne jamais désactiver le MFA pour diagnostiquer une panne. Conserver les volumes et surveiller la mémoire du serveur. Le délai de rétention du [guide de staging](../../../docs/staging-logging.md) est repris à titre provisoire. Le contrôle de collecte de staging avec accès anonyme ne s’applique pas à cette pile privée.
