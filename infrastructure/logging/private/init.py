"""Initialise once on the target host. Never print the initial password or MFA seed."""
import json
import os
import secrets
import subprocess
from pathlib import Path

os.umask(0o077)
root = Path.cwd()
if not (root / "realm.template").exists() or (root / "identity").exists():
    raise SystemExit("Expected a new, uninitialised bundle")


def write(name, text, uid):
    p = root / name
    with p.open("x") as f:
        f.write(text)
    os.chown(p, uid, -1)


for name, uid in [("tls", 101), ("identity", 1000), ("postgres", 70), ("journal", 10001),
                  ("grafana", 472), ("positions", 0)]:
    (root / name).mkdir()
    os.chown(name, uid, -1)

subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:3072", "-nodes", "-days", "180",
                "-keyout", "tls/site.key", "-out", "tls/site.crt", "-subj", "/CN=grafana-clinia.localhost",
                "-addext", "subjectAltName=DNS:grafana-clinia.localhost,DNS:connexion-clinia.localhost",
                "-addext", "basicConstraints=critical,CA:FALSE", "-addext", "extendedKeyUsage=serverAuth",
                "-addext", "keyUsage=critical,digitalSignature,keyEncipherment"],
               check=True, stderr=subprocess.DEVNULL)
for name in ["tls/site.key", "tls/site.crt"]:
    os.chown(name, 101, -1)
password, client, db = (secrets.token_hex(24) for _ in range(3))
realm = json.loads(Path("realm.template").read_text())
realm["users"][0]["credentials"][0]["value"] = password
realm["clients"][0]["secret"] = client
write("identity/journaux-realm.json", json.dumps(realm), 1000)
write("identity/keycloak.conf", "db-password=" + db + "\n", 1000)
write("pgpass", db, 70)
write("client-key", client, 472)
write("grafana-key", secrets.token_hex(32), 472)
write("first-login", password, 0)
