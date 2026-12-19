# ClinIA — Consultation

Écran /admin/consultation, API GET /api/admin/survey. Interface en français et en anglais, avec repli sur l’anglais pour les autres langues. Les résultats sont globaux pour les ADMIN et SUPERADMIN. Aucun filtre par clinique.

## Configuration serveur

1. Activer Google Sheets API dans le projet Google Cloud. Créer un compte de service dédié sans rôle IAM sur le projet.
2. Partager uniquement le classeur intermédiaire de statistiques en lecture seule. Ne pas partager les réponses individuelles.
3. En production, conserver la clé dédiée dans /var/lib/clinia/consultation/consultation.json sur l’hôte, lisible uniquement par le processus serveur (UID 10001). Montage en lecture seule sur les deux instances. Ne jamais la commiter ni l’exposer à Vite. Redémarrer les instances après rotation.
4. Vérifier avec un administrateur les totaux et la dernière lecture après une nouvelle réponse. Vérifier le refus 403 avec un compte clinique. Aucun accès public au classeur n’est requis.

L’écran visible interroge le serveur chaque minute et au retour sur l’onglet. Cache serveur de 30 secondes par instance. Seule la plage B2:C31 de Tableau de bord est demandée. Ne pas déplacer ni supprimer les onze essais initiaux. En cas de remplacement du questionnaire, actualiser les libellés, le filtre et les effectifs de référence ainsi que les tests. Si Google Sheets exclut déjà les essais, ClinIA désactive le choix local.

## Staging local avec accès limité aux totaux

Le classeur intermédiaire de staging importe uniquement Tableau de bord B2:C31. Garder le compte de service lecteur et limiter strictement les éditeurs du classeur intermédiaire. La liaison IMPORTRANGE peut introduire un délai supplémentaire. Ne pas remplacer les onze essais initiaux. Les essais supplémentaires comptent comme de nouvelles réponses.

La clé JSON reste dans ~/.config/clinia-staging/consultation.json (mode 600). Le certificat public enregistré expire le 19 décembre 2027. Prévoir sa rotation avant cette date. Les redémarrages conservent la configuration. Pour recréer les deux services en staging, exécuter depuis la racine du dépôt

    CONSULTATION_SHEET_ID=1V18GbSSGftVyXtcqeGeo0Fj8cztP5vZjTbh8umH5MGc docker compose -p clinia_mongo_rs -f docker-compose-mongo-rs-local.yml -f docker-compose-survey-local.yml up -d --no-deps --wait backend backend-replica

Sans secret et uniquement dans les conteneurs locaux de développement mongo-rs-test-backend, une copie volontaire dans /var/local/clinia-survey.json est indiquée comme hors ligne.
