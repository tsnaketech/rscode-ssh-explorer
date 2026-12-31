# SSH Explorer pour RSCode

Travaillez sur des dossiers distants par SSH dans [RSCode](https://github.com/rokartur/rscode), sans rien installer sur le serveur.

RSCode n'inclut pas, pour l'instant, la partie distante dont dépendent les extensions Remote - SSH : des extensions comme Open Remote - SSH ne peuvent donc pas s'y connecter. Celle-ci s'en passe : elle n'utilise que les API publiques et le programme `ssh` de votre poste. Elle devrait aussi fonctionner dans VSCodium et les autres éditeurs compatibles VS Code 1.90 ou plus récent.

Code original, sans lien avec RSCode ni Microsoft.

## Installation

Palette de commandes (`Ctrl+Shift+P`), puis `Extensions: Install from VSIX…`.
Il faut `ssh` sur votre poste et SFTP activé sur le serveur (c'est le cas par défaut avec OpenSSH).

## Utilisation

- Icône **Explorateur distant** : vos hôtes de `~/.ssh/config`, avec leurs espaces de travail et leurs dossiers récents.
- **SSH** en bas à gauche : le menu complet, sur fond bleu quand vous êtes connecté. Tout est aussi dans la palette, catégorie `SSH`.
- Terminal distant, recherche dans les fichiers, redirection de ports, ajout d'un hôte.

`Include`, `ProxyJump`, l'agent SSH et `known_hosts` sont gérés par `ssh`. Les mots de passe restent en mémoire jusqu'à la fermeture de la fenêtre.

## Connexion et déconnexion

Se connecter n'ouvre aucun dossier. Choisissez-le ensuite avec le bouton **Open Folder** habituel de l'Explorateur : tant que vous êtes connecté, il parcourt le serveur, comme **Add Folder to Workspace**.

Les fichiers `.code-workspace` de votre dossier personnel distant (trois niveaux au plus) sont listés sous l'hôte dans l'Explorateur distant, et y restent après la déconnexion. **Actualiser** en cherche de nouveaux tant que vous êtes connecté.

Se déconnecter ferme le dossier, les onglets, les terminaux et les ports de l'hôte, et revient à une fenêtre locale.

Si la connexion est perdue, ou quand une fenêtre distante est rouverte sans elle, une boîte de dialogue propose de se reconnecter ou de revenir en local. Annuler laisse tout ouvert : `SSH: Se reconnecter` rétablit la connexion plus tard. Une coupure réseau silencieuse est détectée en 45 secondes environ.

## Terminal et ports

Tant que vous êtes connecté, le bouton `+`, le menu Terminal et le raccourci ouvrent un terminal du serveur. Pour un terminal de votre poste : `SSH: Ouvrir un terminal local`.
L'onglet **Ports**, à côté du terminal, liste les ports redirigés vers votre poste. Sur un serveur Linux, les ports utilisés sont redirigés automatiquement et ne le sont plus environ 10 secondes après la fin de leur programme. Un message propose d'ouvrir ceux apparus après la connexion. Sous 1024, seuls les ports 80 et 443 sont redirigés. Les ports des serveurs d'autres éditeurs, comme celui de VS Code, ne le sont jamais. Pour ne rien rediriger automatiquement, réglez `sshRscode.detectPorts` sur `list` ou `off`. Les ports que vous ajoutez et ceux que vous arrêtez sont retenus pour chaque workspace. Seuls les programmes de votre compte affichent leur nom, sauf si vous vous connectez en root.
`sshRscode.forwardOnConnect` redirige des ports dès la connexion.

Survolez un port redirigé, ou faites un clic droit dessus, pour l'ouvrir dans le navigateur ou dans l'éditeur, copier son adresse ou l'arrêter. `…` règle son nom, son port local et HTTP ou HTTPS. `sshRscode.portsAttributes` le fait d'avance, par port, plage ou commande, et dit que faire quand un port est redirigé automatiquement :

```json
"sshRscode.portsAttributes": {
  "3000": { "label": "App", "onAutoForward": "openPreview" },
  "40000-55000": { "onAutoForward": "ignore" },
  ".*": { "onAutoForward": "silent" }
}
```

Tous les ports redirigés d'un hôte partagent une seule connexion (`ssh -D`). Tant qu'elle est ouverte, les programmes de votre poste peuvent joindre le réseau du serveur par un port au hasard de `127.0.0.1`, comme avec Remote - SSH.

Dans un terminal distant, Ctrl+clic sur une adresse comme `http://localhost:3000` redirige d'abord le port.

## Clic droit dans l'Explorateur

- **Ouvrir dans le terminal intégré** ouvre un terminal distant dans le dossier, ou dans celui du fichier.
- **Télécharger…** copie les fichiers et dossiers sélectionnés dans un dossier de votre poste. Rien n'est écrasé : un nom déjà pris reçoit un numéro. Les liens vers des dossiers sont ignorés.
- **Git : afficher l'historique du fichier** liste les 200 derniers commits d'un fichier ou d'un dossier, puis montre ce que le commit choisi a changé. La liste s'arrête là où un fichier a été renommé.

## Tâches du workspace

Les tâches d'un fichier `.code-workspace` s'exécutent sur le serveur, dans des terminaux qui gardent leur nom, leur icône et leur couleur. Celles marquées `"runOn": "folderOpen"` démarrent une fois la connexion établie, si le workspace est approuvé. Votre accord est demandé une fois par workspace, puis de nouveau si ces tâches changent. Dans vos réglages utilisateur, `task.allowAutomaticTasks` à `on` ou `off` répond pour tous les workspaces ; l'éditeur l'ignore dans un fichier de workspace. Pour les autres : `SSH: Exécuter une tâche du workspace…`.

## Source Control

Les dépôts Git des dossiers ouverts, et ceux placés juste en dessous, apparaissent dans la vue Source Control. Cliquez sur un fichier pour le comparer, ajoutez-le à l'index avec `+`, puis validez, récupérez ou envoyez avec les boutons au-dessus du message. Si l'index est vide, l'extension propose de tout valider. Elle vous avertit aussi avant un commit si un fichier n'est pas enregistré, et avant d'ajouter à l'index un fichier qui contient encore des marques de conflit.

`git` tourne sur le serveur, avec sa configuration et ses identifiants, et seulement dans un workspace approuvé : un dépôt peut lancer ses propres programmes. La vue est relue à l'enregistrement, au retour dans la fenêtre et toutes les 8 secondes environ. Elle utilise une connexion SSH de plus. Il faut Git 2.11 ou plus récent et un shell POSIX sur le serveur.

## Fenêtres ouvertes par l'éditeur

Les fenêtres WSL, conteneur et Remote - SSH ne sont pas modifiées. Dans RSCode, qui ne sait pas lire les workspaces créés par VS Code Remote - SSH, leurs dossiers sont rouverts par l'extension.

## Couleurs et langue

L'interface suit la langue de l'éditeur (français ou anglais). Pour changer les couleurs, modifiez `sshRscode.connectedForeground` et `statusBarItem.warningBackground` dans `workbench.colorCustomizations`. La seconde s'applique aussi aux autres avertissements de la barre d'état.

## Fichiers créés

Rien n'est installé sur le serveur : pas d'équivalent de `.vscode-server`. Sur votre poste, `ssh` ajoute l'empreinte du serveur à `known_hosts`, et un dossier temporaire `rssh-…` sert à la saisie des mots de passe tant que l'éditeur est ouvert.

## Limites

- Dans RSCode sous Windows, les dossiers d'un `.code-workspace` se réordonnent à la souris. L'ordre est gardé sur votre poste, sans modifier le fichier d'origine. Ailleurs, ils apparaissent comme un seul dossier qui les réunit. Avec plusieurs dossiers, les réglages du fichier y sont aussi appliqués, et relus chaque fois que vous ouvrez le workspace depuis le fichier d'origine ou l'explorateur distant.
- Tâches : seulement celles de type `shell` et `process` du fichier `.code-workspace`, pas celles de `tasks.json`. `${workspaceFolder}` est la seule variable remplacée, et les « problem matchers » sont ignorés.
- Les extensions (Python, Rust, etc.) et le débogueur ne tournent pas sur le serveur. Utilisez le terminal distant pour ces tâches.
- Source Control : ni branches, ni stash, ni annulation des modifications. Si Git demande un mot de passe ou une phrase de clé, l'action échoue : lancez-la dans le terminal distant. Les commits des autres n'apparaissent qu'après un pull. Dans RSCode, les lignes modifiées ne sont pas marquées dans la marge, ce qu'il réserve aux fichiers locaux.
- La recherche intégrée ne parcourt pas les dossiers distants : utilisez `SSH: Rechercher dans les fichiers distants…`.
- Un fichier est réécrit en place, ce qui conserve ses droits et ses liens. Si la connexion tombe pendant l'enregistrement, réenregistrez-le.
- Avec un mot de passe, il est redemandé une fois à l'ouverture du dossier. Les terminaux le réutilisent. Une clé SSH l'évite.
- Sous Windows, l'authentification interactive (code à usage unique) est désactivée, et le mot de passe n'a pas été testé. Préférez une clé ou l'agent SSH.

## Développement

    pnpm install
    pnpm run package

Tests, sous Linux et avec Bun, dans une machine jetable : `sudo sh test/server.sh start`, puis `pnpm test`.

## Contribuer

Les tickets et les pull requests sont bienvenus sur [GitHub](https://github.com/tsnaketech/rscode-ssh-explorer/issues).

- Pour un bug, indiquez votre éditeur, sa version, votre système et le journal (`SSH: Afficher le journal`). Retirez-en d'abord les noms d'hôte et les adresses.
- Avant une pull request, lancez `pnpm run package` et les tests. Discutez d'abord des gros changements dans un ticket.
- Code original uniquement : rien de copié ni de décompilé depuis Remote - SSH de Microsoft, dont la licence l'interdit.
- Chaque nouveau texte doit exister en anglais et en français. [AGENTS.md](AGENTS.md) donne les règles du projet.

Les contributions sont acceptées sous la licence du projet.

## Licence

[MIT](LICENSE)
