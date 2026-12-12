"""Poll the private Grafana stack from its host, even when the stack is down."""
import datetime
import http.client
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time

SERVICES = ("docker-reader", "alloy", "loki", "grafana", "entree", "identite", "comptes")
FORMAT = "{{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}"
DELAYS = {"unhealthy": 0, "starting": 240}
SLACK = "hooks.slack.com"


def docker(*args):
    result = subprocess.run(["/usr/bin/docker", *args], check=True, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, timeout=8)
    return result.stdout.splitlines()


def snapshot(project):
    names = {f"{name}-{project}": name for name in SERVICES}
    found = docker("ps", "-a", "--filter", f"label=com.docker.compose.project={project}",
                   "--format", "{{.Names}}")
    selected = sorted(names.keys() & set(found))
    states = dict.fromkeys(SERVICES, "missing")
    if selected:
        for row in docker("inspect", "--type", "container", "--format", FORMAT, *selected):
            container, status, health = row.split()
            state = health if status == "running" else status
            if state not in {"healthy", "starting", "unhealthy", "exited", "paused",
                             "created", "restarting", "removing", "dead", "none"}:
                state = "unknown"
            states[names[container.lstrip("/")]] = state
    return {**states, "docker": "healthy"}


def slack_path(config):
    for line in config.splitlines():
        line = line.strip().removeprefix("export ")
        if line.startswith("ALERT_WEBHOOK_URL="):
            url = shlex.split(line, comments=True)[0].partition("=")[2]
            match = re.fullmatch(r"https://hooks\.slack\.com(/services/[\w-]+/[\w-]+/[\w-]+)", url)
            if match:
                return match[1]
    raise ValueError("Slack configuration invalid")


def send(path, text):
    connection = http.client.HTTPSConnection(SLACK, timeout=8)
    try:
        connection.request("POST", path, json.dumps({"text": text}), {"Content-Type": "application/json"})
        response = connection.getresponse()
        return response.status == 200 and response.read(64).strip() == b"ok"
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def update(history, states, now, notify):
    # Only an observed healthy result rearms a component. Preserve unrelated
    # incidents when Docker itself is unavailable.
    due = []
    for name, state in states.items():
        if state == "healthy":
            history.pop(name, None)
            continue
        incident = history.setdefault(name, {"since": now, "sent": False})
        if not incident["sent"] and now - incident["since"] >= DELAYS.get(state, 55):
            due.append(name)
    if not due:
        return True
    stamp = datetime.datetime.fromtimestamp(now, datetime.timezone.utc).isoformat(timespec="seconds")
    message = f"[PROD] ClinIA • Grafana privé • Alerte de santé • {stamp}\n"
    message += "\n".join(f"• {name} — {states[name]}" for name in due)
    if not notify(message):
        return False
    for name in due:
        history[name]["sent"] = True
    print("slack=accepted services=" + ",".join(due))
    return True


def poll(project, state_file, notify):
    if not re.fullmatch("[a-z0-9]{12,40}", project):
        raise ValueError("Invalid service ID")
    history = json.loads(state_file.read_text()) if state_file.exists() else {}
    try:
        states = snapshot(project)
    except (OSError, subprocess.SubprocessError, KeyError, ValueError):
        states = {"docker": "unavailable"}
    sent = update(history, states, int(time.time()), notify)
    tmp = state_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(history))
    tmp.replace(state_file)
    if history or not sent:
        print("incident=" + ",".join(sorted(history)) + (" slack=retry" if not sent else ""))
    else:
        print("healthy=7")
    return 0 if sent else 1


if __name__ == "__main__":
    try:
        config = Path(os.environ["CREDENTIALS_DIRECTORY"], "slack").read_text()
        path = slack_path(config)
        result = poll(sys.argv[1], Path(os.environ["STATE_DIRECTORY"], "incidents.json"),
                      lambda text: send(path, text))
    except Exception as error:
        # Never print a webhook, credential, response body or container log.
        print("monitor_error=" + type(error).__name__, file=sys.stderr)
        result = 1
    sys.exit(result)
