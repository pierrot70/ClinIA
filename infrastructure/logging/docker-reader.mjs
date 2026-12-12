// Only this service can access the Docker socket. Return fixed, minimal
// responses for Alloy; never proxy arbitrary paths, headers or request bodies.
import http from "node:http";
import { pipeline } from "node:stream/promises";

const projects = new Map([
  ["clinia_mongo_rs", new Set(["backend", "backend-replica", "mongo-rs-1", "mongo-rs-2", "mongo-rs-3"])],
  ["clinia-logs", new Set(["frontend"])],
  ["clinia-log-drill", new Set(["frontend", "backend", "mongo"])],
]);

function docker(path) {
  return new Promise((resolve, reject) => {
    const request = http.get({ socketPath: "/var/run/docker.sock", path }, resolve);
    request.on("error", reject);
  });
}

async function readJson(path) {
  const response = await docker(path);
  if (response.statusCode !== 200) {
    response.resume();
    const error = new Error("Docker metadata unavailable");
    error.statusCode = response.statusCode === 404 ? 404 : 502;
    throw error;
  }
  let body = "";
  response.setEncoding("utf8");
  for await (const chunk of response) body += chunk;
  return JSON.parse(body);
}

function json(response, value) {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

let allowed = new Set();

async function discover() {
  const targets = [];
  const ids = new Set();
  for (const { Id, Labels } of await readJson("/containers/json")) {
    const project = Labels["com.docker.compose.project"];
    const service = Labels["com.docker.compose.service"];
    if (!projects.get(project)?.has(service)) continue;
    ids.add(Id);
    targets.push({
      targets: ["localhost:80"],
      labels: {
        __meta_docker_container_id: Id,
        service_name: service,
        environment: project === "clinia-log-drill" ? "drill" : "staging",
      },
    });
  }
  allowed = ids;
  return targets;
}

async function serve(req, res) {
  const url = new URL(req.url, "http://docker-reader");
  if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(403).end();
  if (url.pathname === "/targets") return json(res, await discover());
  if (url.pathname === "/_ping") {
    const ping = await docker("/_ping");
    ping.resume();
    res.setHeader("API-Version", ping.headers["api-version"]);
    return res.end("OK");
  }
  const match = url.pathname.match(/^\/(?:v\d+\.\d+\/)?containers\/([a-f0-9]{64})\/(json|logs)$/);
  if (!match || !allowed.has(match[1])) return res.writeHead(404).end();
  const path = "/containers/" + match[1];
  if (match[2] === "json") {
    const { Config, State } = await readJson(path + "/json");
    return json(res, {
      Config: { Tty: Config.Tty },
      State: { Running: State.Running, FinishedAt: State.FinishedAt },
    });
  }
  // Avoid importing weeks of pre-existing history on initial discovery.
  const cursor = url.searchParams.get("since");
  const since = /^[1-9]\d{0,10}$/.test(cursor) ? cursor : Math.floor(Date.now() / 1000) - 1800;
  const stream = await docker(path + "/logs?stdout=1&stderr=1&timestamps=1&follow=1&since=" + since);
  if (stream.statusCode !== 200) {
    stream.resume();
    return res.writeHead(stream.statusCode).end();
  }
  res.writeHead(200, { "Content-Type": stream.headers["content-type"] });
  res.flushHeaders();
  await pipeline(stream, res);
}

http.createServer((req, res) => {
  serve(req, res).catch((error) => {
    if (!res.headersSent) res.writeHead(error.statusCode === 404 ? 404 : 502);
    res.end();
  });
}).listen(8080);
