#!/usr/bin/env python3
"""Exercise staging log persistence without restarting ClinIA or its database."""
import json
import os
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STACK = ROOT / "infrastructure/logging/compose.yaml"
GRAFANA = "http://127.0.0.1:3300"
QUERY = GRAFANA + "/api/datasources/proxy/uid/clinia/loki/api/v1/query_range"
NODE = "node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4"
PROJECT = "clinia-log-drill"
CANARY = "private-canary@example.invalid"


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True, stdin=subprocess.DEVNULL)


def fixtures(second):
    status = 204 if second else 201
    event = "APP_SHUTDOWN_STATE_INIT_FAILED" if second else "MONGO_CONNECTION_FAILED"
    code = 21702 if second else 21701
    lines = {
        "frontend": f'127.0.0.1 - - [test] "GET /?email={CANARY} HTTP/1.1" {status} 1',
        "backend": f"event: '{event}', secret: '{CANARY}'",
        "mongo": json.dumps({"t": {"$date": "test"}, "s": "W", "c": "REPL",
                             "id": code, "attr": {"secret": CANARY}}, separators=(",", ":")),
    }
    expected = {
        ("frontend", f"http method=GET status={status}"),
        ("backend", f"backend event={event}"),
        ("mongo", f"mongo severity=W component=REPL id={code}"),
    }
    services = {}
    for service, line in lines.items():
        services[service] = {
            "image": NODE,
            "command": ["node", "-e", "console.log(process.argv[1]); console.log(process.argv[2]); setInterval(()=>{},60000)",
                        line.replace("$", "$$"), CANARY],
            "logging": {"driver": "json-file" if second else "local"},
            "network_mode": "none",
        }
    return {"services": services}, expected


def verify(start, expected):
    params = urllib.parse.urlencode({"query": '{environment="drill"}', "start": start, "limit": 200})
    deadline = time.monotonic() + 100
    received = set()
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(QUERY + "?" + params, timeout=5) as response:
                result = json.load(response)["data"]["result"]
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            time.sleep(2)
            continue
        if CANARY in json.dumps(result):
            raise RuntimeError("Sensitive canary persisted")
        received = {(row["stream"]["service_name"], entry[1])
                    for row in result for entry in row["values"]}
        if received - expected:
            raise RuntimeError("Unexpected unfiltered event")
        if received == expected:
            print(f"Verified {len(expected)} sanitized events", flush=True)
            return
        time.sleep(2)
    raise RuntimeError(f"Missing events: {expected - received}")


def check_alerts():
    messages = []

    class Receiver(BaseHTTPRequestHandler):
        def do_POST(self):
            messages.append(json.loads(self.rfile.read(int(self.headers["Content-Length"])))["text"])
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args):
            pass

    with HTTPServer(("127.0.0.1", 0), Receiver) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(PATH=os.environ["PATH"], CHECK_CONTAINERS="false", CHECK_LOGGING="true",
                   ALERT_ORIGIN="STAGING", ALERT_WEBHOOK_FORMAT="slack",
                   ALERT_WEBHOOK_URL=f"http://127.0.0.1:{server.server_port}/")
        for failed in (False, True):
            if failed:
                env["LOGGING_FRONTEND_URL"] = env["ALERT_WEBHOOK_URL"]
            result = subprocess.run(["bash", "scripts/production-health-check.sh"], cwd=ROOT,
                                    env=env, capture_output=True, text=True, timeout=65)
            if result.returncode != (2 if failed else 0) or " timestamp=" not in result.stdout:
                raise RuntimeError("Unexpected probe result: " + result.stdout)
        server.shutdown()
    if len(messages) != 1 or "[failed][STAGING]" not in messages[0] or "CRITICAL logging" not in messages[0]:
        raise RuntimeError("Unexpected notification")
    print("Healthy probe OK, simulated failure delivered once to local Slack receiver")


def main():
    if subprocess.check_output(["docker", "ps", "-aq", "--filter",
                                f"label=com.docker.compose.project={PROJECT}"]).strip():
        raise RuntimeError("A logging drill already exists")
    with tempfile.TemporaryDirectory() as directory:
        manifest = Path(directory) / "compose.json"
        compose = ["docker", "compose", "-p", PROJECT, "-f", str(manifest)]
        start = time.time_ns()
        first, before = fixtures(False)
        manifest.write_text(json.dumps(first))
        try:
            run(*compose, "up", "-d", "--pull", "never")
            verify(start, before)
            run(*compose, "down")
            run("docker", "compose", "-f", str(STACK), "up", "-d", "--force-recreate",
                "--pull", "never", "docker-reader", "alloy", "loki", "grafana")
            verify(start, before)
            second, after = fixtures(True)
            manifest.write_text(json.dumps(second))
            run(*compose, "up", "-d", "--pull", "never")
            verify(start, before | after)
            check_alerts()
        finally:
            run(*compose, "down")


if __name__ == "__main__":
    main()
