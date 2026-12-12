"""Build private monitoring configuration. Run from the checkout with Python + PyYAML."""
import json
import sys
from pathlib import Path
import yaml

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
REMOTE = "/data/clinia-observability"
GRAFANA = "https://grafana-clinia.localhost:13300"
LOGIN = "https://connexion-clinia.localhost:13300"
TOKEN = "http://127.0.0.1:8080/realms/journaux/protocol/openid-connect/"
REALM = {
    "realm": "journaux", "enabled": True, "displayName": "ClinIA Grafana",
    "registrationAllowed": False, "resetPasswordAllowed": False, "rememberMe": False,
    "bruteForceProtected": True, "failureFactor": 5, "waitIncrementSeconds": 60,
    "maxFailureWaitSeconds": 900, "ssoSessionIdleTimeout": 900, "ssoSessionMaxLifespan": 3600,
    "otpPolicyType": "totp", "otpPolicyAlgorithm": "HmacSHA1", "otpPolicyDigits": 6,
    "otpPolicyPeriod": 30, "otpPolicyLookAheadWindow": 1, "otpPolicyCodeReusable": False,
    "eventsEnabled": True, "eventsExpiration": 7776000,
    "browserFlow": "Password and OTP",
    "authenticationFlows": [{
        "alias": "Password and OTP", "providerId": "basic-flow", "topLevel": True,
        "builtIn": False, "authenticationExecutions": [
            {"authenticator": key, "requirement": "REQUIRED", "priority": i,
             "authenticatorFlow": False, "userSetupAllowed": True}
            for i, key in enumerate(["auth-username-password-form", "auth-otp-form"], 1)
        ]}],
    "users": [{"username": "observateur", "enabled": True, "email": "observateur@example.invalid",
               "emailVerified": True, "firstName": "ClinIA", "lastName": "Exploitation",
               "requiredActions": ["UPDATE_PASSWORD", "CONFIGURE_TOTP"],
               "credentials": [{"type": "password", "temporary": True}]}],
    "clients": [{"clientId": "grafana", "enabled": True, "publicClient": False,
                 "redirectUris": [GRAFANA + "/login/generic_oauth"], "standardFlowEnabled": True,
                 "directAccessGrantsEnabled": False, "implicitFlowEnabled": False,
                 "serviceAccountsEnabled": False, "attributes": {"pkce.code.challenge.method": "S256"}}],
}


def healthcheck(name):
    """Probe the private endpoints from inside the shared network namespace."""
    def http_status(port, path):
        # Alloy and Keycloak include Bash but neither curl nor wget.
        return ["CMD", "bash", "-ec", (
            f"exec 3<>/dev/tcp/127.0.0.1/{port}; "
            f"printf 'GET {path} HTTP/1.0\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3; "
            "head -n 1 <&3 | grep -Eq '^HTTP/1[.][01] 200 '"
        )]

    wget = ["wget", "-q", "-T", "3", "-O", "/dev/null"]
    curl = ["CMD", "curl", "-fsS", "--max-time", "3"]
    tests = {
        "docker-reader": ["CMD", *wget, "http://127.0.0.1:9080/targets"],
        "alloy": http_status(12345, "/-/healthy"),
        "loki": ["CMD", "/busybox", *wget, "http://127.0.0.1:3100/ready"],
        "grafana": [*curl, "-o", "/dev/null", "http://127.0.0.1:3000/api/health"],
        "entree": [*curl, "--cacert", "/tls/site.crt", "--resolve", "grafana-clinia.localhost:8443:127.0.0.1",
                   "-o", "/dev/null", "https://grafana-clinia.localhost:8443/api/health"],
        "identite": http_status(8080, "/realms/journaux/.well-known/openid-configuration"),
        "comptes": ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "keycloak", "-d", "keycloak", "-t", "3"],
    }
    grace = {"identite": "180s", "loki": "90s", "grafana": "90s", "entree": "90s"}
    return {"test": tests[name], "interval": "30s", "timeout": "5s", "retries": 3,
            "start_period": grace.get(name, "30s")}



def build(dest, project, local):
    dest.mkdir(exist_ok=True, parents=True)
    base = str(dest.resolve()) if local else REMOTE
    services = yaml.safe_load((BASE / "compose.yaml").read_text())["services"]
    edge = services.pop("frontend")
    edge.pop("ports")
    edge.pop("networks")
    edge["volumes"] = [f"{base}/edge.conf:/etc/nginx/conf.d/default.conf:ro", f"{base}/tls:/tls:ro"]
    if local:
        edge["ports"] = ["127.0.0.1:13300:8443"]
    services["entree"] = edge
    (dest / "edge.conf").write_bytes((HERE / "edge.conf").read_bytes())
    (dest / "realm.template").write_text(json.dumps(REALM))
    services["identite"] = {
        "image": "quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43",
        "command": ["start", "--import-realm"],
        "environment": {"KC_DB": "postgres", "KC_DB_URL": "jdbc:postgresql://127.0.0.1:5432/keycloak",
                        "KC_DB_USERNAME": "keycloak", "KC_HTTP_ENABLED": "true",
                        "KC_HTTP_HOST": "127.0.0.1", "KC_HOSTNAME": LOGIN, "KC_PROXY_HEADERS": "xforwarded",
                        "KC_CACHE": "local", "KC_HTTP_POOL_MAX_THREADS": "12", "KC_DB_POOL_MAX_SIZE": "8",
                        "JAVA_OPTS_KC_HEAP": "-Xms96m -Xmx320m", "JAVA_OPTS_APPEND": "-XX:ActiveProcessorCount=2"},
        "volumes": [f"{base}/identity/keycloak.conf:/opt/keycloak/conf/keycloak.conf:ro",
                    f"{base}/identity/journaux-realm.json:/opt/keycloak/data/import/journaux-realm.json:ro"],
        "depends_on": ["comptes"],
    }
    services["comptes"] = {
        "image": "postgres:17-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67",
        "command": ["postgres", "-c", "listen_addresses=127.0.0.1", "-c", "shared_buffers=32MB",
                    "-c", "max_connections=25"],
        "environment": {"POSTGRES_USER": "keycloak", "POSTGRES_PASSWORD_FILE": "/run/pgpass"},
        "volumes": [f"{base}/postgres:/var/lib/postgresql/data", f"{base}/pgpass:/run/pgpass:ro"],
    }
    graf = services["grafana"]
    graf["depends_on"] = ["loki", "identite"]
    graf.pop("ports")
    graf["environment"].update({
        "GF_SERVER_HTTP_ADDR": "127.0.0.1", "GF_SERVER_ROOT_URL": GRAFANA + "/",
        "GF_AUTH_ANONYMOUS_ENABLED": "false", "GF_AUTH_BASIC_ENABLED": "false",
        "GF_AUTH_LOGIN_MAXIMUM_INACTIVE_LIFETIME_DURATION": "15m",
        "GF_AUTH_LOGIN_MAXIMUM_LIFETIME_DURATION": "1h",
        "GF_SECURITY_COOKIE_SECURE": "true", "GF_SECURITY_COOKIE_SAMESITE": "lax",
        "GF_SECURITY_SECRET_KEY__FILE": "/run/grafana-key",
        "GF_AUTH_GENERIC_OAUTH_ENABLED": "true", "GF_AUTH_GENERIC_OAUTH_NAME": "ClinIA MFA",
        "GF_AUTH_GENERIC_OAUTH_ALLOW_SIGN_UP": "true", "GF_AUTH_GENERIC_OAUTH_CLIENT_ID": "grafana",
        "GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET__FILE": "/run/client-key",
        "GF_AUTH_GENERIC_OAUTH_USE_PKCE": "true", "GF_AUTH_GENERIC_OAUTH_SCOPES": "openid profile email",
        "GF_AUTH_GENERIC_OAUTH_AUTH_URL": LOGIN + "/realms/journaux/protocol/openid-connect/auth",
        "GF_AUTH_GENERIC_OAUTH_TOKEN_URL": TOKEN + "token", "GF_AUTH_GENERIC_OAUTH_API_URL": TOKEN + "userinfo",
        "GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH": "preferred_username == 'observateur' && 'Viewer'",
        "GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_STRICT": "true", "GF_AUTH_GENERIC_OAUTH_LOGIN_ATTRIBUTE_PATH": "preferred_username",
        "GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH": "/etc/clinia-dashboards/production.json",
    })
    graf["volumes"] = [f"{base}/grafana-key:/run/grafana-key:ro", f"{base}/client-key:/run/client-key:ro",
                       f"{base}/provider.yaml:/etc/grafana/provisioning/dashboards/clinia.yaml:ro",
                       f"{base}/datasource.yaml:/etc/grafana/provisioning/datasources/clinia.yaml:ro",
                       f"{base}/production.json:/etc/clinia-dashboards/production.json:ro",
                       f"{base}/grafana:/var/lib/grafana"]
    (dest / "provider.yaml").write_bytes((BASE / "provider.yaml").read_bytes())
    (dest / "datasource.yaml").write_text((BASE / "datasource.yaml").read_text().replace(
        "http://loki:", "http://127.0.0.1:").replace("staging", "production"))
    (dest / "production.json").write_text((BASE / "staging.json").read_text().replace(
        "staging", "production").replace("mongo-rs-.*", "mongo.*"))
    reader = services["docker-reader"]
    reader["user"] = f"101:{int(sys.argv[3])}" if not local else "101:0"
    reader["volumes"][1] = f"{base}/docker-reader.mjs:/docker-reader.mjs:ro"
    js = (BASE / "docker-reader.mjs").read_text()
    allow = {project: ["frontend", "backend", "backend-replica", "mongo", "mongo-replica-1", "mongo-replica-2"]}
    js = js[:js.index("const projects")] + "const projects = new Map(Object.entries(" + json.dumps(allow) + ").map(([p,s])=>[p,new Set(s)]));\n" + js[js.index("function docker"):]
    js = js.replace('project === "clinia-log-drill" ? "drill" : "staging"', '"production"')
    (dest / "docker-reader.mjs").write_text(js.replace(".listen(8080);", '.listen(9080, "127.0.0.1");'))
    services["alloy"]["volumes"] = [f"{base}/clinia.alloy:/etc/alloy/clinia.alloy:ro", f"{base}/positions:/var/lib/alloy"]
    services["alloy"]["command"].insert(1, "--server.http.listen-addr=127.0.0.1:12345")
    (dest / "clinia.alloy").write_text((BASE / "clinia.alloy").read_text().replace(
        "docker-reader:8080", "127.0.0.1:9080").replace("loki:3100", "127.0.0.1:3100"))
    services["loki"]["volumes"] = [f"{base}/loki.yaml:/etc/loki/clinia.yaml:ro", f"{base}/journal:/loki"]
    (dest / "loki.yaml").write_text((BASE / "loki.yaml").read_text().replace(
        "  http_listen_port:", "  http_listen_address: 127.0.0.1\n  grpc_listen_address: 127.0.0.1\n  http_listen_port:").replace(
        "  replication_factor:", "  instance_addr: 127.0.0.1\n  replication_factor:"))
    # Loki is distroless. Supply only the host's static BusyBox executable, read-only.
    busybox = f"{base}/busybox" if local else "/usr/bin/busybox"
    services["loki"]["volumes"].append(f"{busybox}:/busybox:ro")
    limits = dict(entree=48, identite=704, comptes=128, grafana=320, loki=320, alloy=180, **{"docker-reader": 64})
    for name, svc in services.items():
        svc["healthcheck"] = healthcheck(name)
        svc.pop("networks", None)
        svc["restart"] = "unless-stopped"
        svc["mem_limit"] = str(limits[name]) + "m"
        svc["labels"] = ["traefik.enable=false"]
        svc["logging"] = {"driver": "local", "options": {"max-size": "5m", "max-file": "2"}}
        if name != "entree":
            svc["network_mode"] = "service:entree"
            svc.setdefault("depends_on", []).append("entree")
    if local:
        services.pop("docker-reader")
        services.pop("alloy")
    (dest / "compose.yaml").write_text(yaml.safe_dump({"services": services}, sort_keys=False, width=256))


if __name__ == "__main__":
    build(Path(sys.argv[1]), sys.argv[2], "--local" in sys.argv)
