import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import subprocess

import monitor_grafana as monitor


class MonitorTests(unittest.TestCase):
    def test_each_service_and_no_duplicates(self):
        for name in monitor.SERVICES:
            with self.subTest(service=name):
                state, notify = {}, Mock(return_value=True)
                monitor.update(state, {name: "healthy"}, 0, notify)
                notify.assert_not_called()
                monitor.update(state, {name: "unhealthy"}, 60, notify)
                monitor.update(state, {name: "unhealthy"}, 120, notify)
                monitor.update(state, {"docker": "unavailable"}, 150, notify)
                monitor.update(state, {name: "starting"}, 200, notify)
                notify.assert_called_once()
                self.assertIn(name + " — unhealthy", notify.call_args.args[0])
                monitor.update(state, {name: "healthy", "docker": "healthy"}, 240, notify)
                self.assertEqual(state, {})
                monitor.update(state, {name: "unhealthy"}, 300, notify)
                self.assertEqual(notify.call_count, 2)

    def test_grace_and_grouping(self):
        state, notify = {}, Mock(return_value=True)
        monitor.update(state, {"identite": "starting", "comptes": "missing"}, 0, notify)
        monitor.update(state, {"identite": "starting", "comptes": "healthy"}, 180, notify)
        notify.assert_not_called()
        monitor.update(state, {"identite": "starting", "loki": "unhealthy"}, 240, notify)
        notify.assert_called_once()
        self.assertIn("identite — starting", notify.call_args.args[0])
        self.assertIn("loki — unhealthy", notify.call_args.args[0])

    def test_other_failures(self):
        for failure in ["missing", "exited", "none", "unavailable", "restarting", "paused"]:
            state, notify = {}, Mock(return_value=True)
            monitor.update(state, {"grafana": failure}, 0, notify)
            notify.assert_not_called()
            monitor.update(state, {"grafana": failure}, 60, notify)
            notify.assert_called_once()

    def test_snapshot_filters_project_and_preserves_missing(self):
        with patch.object(monitor, "docker", side_effect=[
            ["grafana-demo", "identite-demo", "entree-demo", "alloy-another"],
            ["/grafana-demo exited healthy", "/identite-demo running healthy", "/entree-demo running none"]
        ]) as cli:
            result = monitor.snapshot("demo")
            self.assertEqual(result["grafana"], "exited")
            self.assertEqual(result["identite"], "healthy")
            self.assertEqual(result["entree"], "none")
            self.assertEqual(result["alloy"], "missing")
            self.assertNotIn("alloy-another", cli.call_args.args)
            self.assertEqual(len(result), 8)

    def test_docker_timeout_retry_and_persistence(self):
        notify = Mock(side_effect=[False, True])
        with tempfile.TemporaryDirectory() as tmp, patch.object(
            monitor, "docker", side_effect=subprocess.TimeoutExpired("docker", 8)
        ), patch.object(monitor.time, "time", side_effect=[0, 60, 120, 180]):
            file = Path(tmp, "state.json")
            for expected in (0, 1, 0, 0):
                self.assertEqual(monitor.poll("fakeproject123", file, notify), expected)
            self.assertEqual(notify.call_count, 2)
            self.assertIn("docker — unavailable", notify.call_args.args[0])
            self.assertTrue(json.loads(file.read_text())["docker"]["sent"])

    def test_slack_protocol_offline(self):
        path = monitor.slack_path("ALERT_WEBHOOK_URL='https://hooks.slack.com/services/X/Y/Z'")
        with self.assertRaises(ValueError):
            monitor.slack_path("ALERT_WEBHOOK_URL=https://wrong.invalid/services/X/Y/Z")
        with patch.object(monitor.http.client, "HTTPSConnection") as client:
            response = client.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b"ok"
            self.assertTrue(monitor.send(path, "test"))
            self.assertEqual(json.loads(client.return_value.request.call_args.args[2]), {"text": "test"})
            response.status = 429
            self.assertFalse(monitor.send(path, "test"))
            response.status = 200
            response.read.return_value = b"invalid"
            self.assertFalse(monitor.send(path, "test"))


if __name__ == "__main__":
    unittest.main()
