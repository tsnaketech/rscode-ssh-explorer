#!/bin/sh
# Prépare le serveur SSH attendu par `pnpm test` : un compte « tester » et sshd sur 127.0.0.1:2222.
# À lancer en root dans une machine jetable (conteneur, WSL de test), jamais sur un serveur réel :
# le compte a un mot de passe public et une clé sans protection.
#   sh test/server.sh start | stop
set -eu
D=/tmp/t
case "${1:-start}" in
stop) kill "$(cat $D/pid)"; exit ;;
esac
command -v sshd >/dev/null || [ -x /usr/sbin/sshd ] || { echo "Installez openssh-server et openssh-client." >&2; exit 1; }
command -v git >/dev/null || { echo "Installez git." >&2; exit 1; }
id tester >/dev/null 2>&1 || useradd -m -s /bin/bash tester
echo "tester:pa ss'w0rd" | chpasswd
mkdir -p /run/sshd $D
[ -f $D/k ] || ssh-keygen -q -t ed25519 -N '' -f $D/k
[ -f $D/hk ] || ssh-keygen -q -t ed25519 -N '' -f $D/hk
install -d -m700 -o tester -g tester /home/tester/.ssh
install -m600 -o tester -g tester $D/k.pub /home/tester/.ssh/authorized_keys
cat > $D/config <<'C'
Include extra_*.conf
Host "Cle" autre # commentaire
  HostName 127.0.0.1
  Port 2222
  User tester
  IdentityFile /tmp/t/k
  IdentitiesOnly yes
  UserKnownHostsFile /tmp/t/known
Host=mdp
  HostName=127.0.0.1
  Port 2222
  User tester
  PubkeyAuthentication no
  UserKnownHostsFile /tmp/t/known2
Host rebond
  HostName 127.0.0.1
  Port 2222
  User tester
  IdentityFile /tmp/t/k
  ProxyJump Cle
  UserKnownHostsFile /tmp/t/known
Host mort
  HostName 127.0.0.1
  Port 2
Host *.exemple !x
  User z
C
# Lancé avec sudo : la clé et le dossier reviennent à la personne qui lancera les tests.
[ -z "${SUDO_UID:-}" ] || chown "$SUDO_UID:${SUDO_GID:-$SUDO_UID}" $D $D/k $D/k.pub $D/config
/usr/sbin/sshd -p 2222 -h $D/hk -o ListenAddress=127.0.0.1 -o PidFile=$D/pid -o PasswordAuthentication=yes -o KbdInteractiveAuthentication=yes -o UsePAM=yes -E $D/sshd.log
echo "Serveur prêt. Lancez : pnpm test"
