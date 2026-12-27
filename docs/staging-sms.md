# Essai SMS local de ClinIA

Le parcours de connexion sur le port 5174 utilise les identifiants de staging. Il devient disponible pour un seul compte actif SUPERADMIN lorsque Node fonctionne en mode development avec le fichier local backend/.env.sms.local. Ce fichier JSON hors Git contient l’identifiant du compte, les empreintes SHA-256 du courriel et du numéro vérifié, le numéro masqué, l’origine mobile privée et la clé interne aléatoire. Les champs sont id, email, phoneHash, mask, mobile et key. La passerelle utilise la même clé et la même empreinte de numéro dans /state/login.json. Protéger ces fichiers en mode 0600. Les réglages de la passerelle restent sur la boucle locale du Lenovo. Le jeton Twilio est saisi localement et disparaît au redémarrage.

Le serveur valide le mot de passe avant toute demande de code. Un code du prototype ne permet pas d’ouvrir de session. La passerelle reçoit l’identifiant de la demande MFA et transmet la langue active au moment de chaque envoi à Twilio Verify. Le numéro est fixe. La fenêtre de test autorise deux envois sur quinze minutes espacés d’au moins une minute. Les délais et tentatives de connexion du serveur continuent de s’appliquer.

La reconnaissance facultative utilise un témoin sécurisé par navigateur. Le serveur enregistre une empreinte et une échéance fixe de trente jours. Un changement de mot de passe invalide la reconnaissance. Le navigateur peut être oublié depuis la page de connexion. La passerelle mobile privée sert seulement les fichiers compilés du test et les routes de connexion autorisées. La compilation se lance depuis frontend avec node staging-mfa/build-phone.mjs.

Les tests de passerelle se lancent depuis frontend/staging-mfa avec node --test test.mjs gateway.node.mjs. Ils utilisent des valeurs fictives et ne déclenchent aucun texto. Les essais sur un téléphone réel nécessitent un numéro vérifié par Twilio. Ne jamais joindre de jeton ou de code à un rapport de test.

En production, le fichier local et les routes de la passerelle de staging sont désactivés. La politique MFA de production reste obligatoire.
