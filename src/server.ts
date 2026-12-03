import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { dirname, resolve } from "node:path";
import { createApp } from "./app.ts";
import { openGame } from "./game.ts";
import { deepSeekModel } from "./model.ts";

const databasePath = resolve(process.env.HOLIGRAIL_SAVE_PATH ?? ".local/game.sqlite");
const port = Number(process.env.HOLIGRAIL_PORT ?? 4317);
const key = process.env.DEEPSEEK_API_KEY?.trim();
const model = key ? deepSeekModel(key, process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash") : undefined;
mkdirSync(dirname(databasePath), { recursive: true });
const game = openGame(databasePath);
const app = createApp(game, model);

const publicFiles: [string, string, string][] = [
  ["/", "index.html", "text/html; charset=utf-8"],
  ["/style.css", "style.css", "text/css; charset=utf-8"],
  ["/play.js", "play.js", "text/javascript; charset=utf-8"],
  ["/character.js", "character.js", "text/javascript; charset=utf-8"],
  ...[
    "shanghai-night", "shanghai-night-mobile",
    "nanjing-night", "nanjing-night-mobile",
    "hangzhou-night", "hangzhou-night-mobile",
    "summoning-desk", "shanghai-cast",
  ].map((name): [string, string, string] => [`/art/${name}.webp`, `art/${name}.webp`, "image/webp"]),
];
const files = new Map(publicFiles.map(([route, name, contentType]) => [
  route,
  { contentType, body: readFileSync(new URL(`../public/${name}`, import.meta.url)) },
] as const));

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 16_000) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const server = createServer(async (incoming, outgoing) => {
  const host = incoming.headers.host ?? "";
  const path = incoming.url ?? "/";
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) || !path.startsWith("/") || path.startsWith("//")) {
    outgoing.writeHead(403).end();
    return;
  }

  outgoing.setHeader("x-content-type-options", "nosniff");
  outgoing.setHeader("content-security-policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(path, `http://${host}`);
    const asset = files.get(url.pathname);
    if (asset && incoming.method === "GET") {
      const cacheControl = asset.contentType === "image/webp" ? "public, max-age=86400" : "no-cache";
      outgoing.writeHead(200, { "content-type": asset.contentType, "cache-control": cacheControl }).end(asset.body);
      return;
    }
    if (url.pathname === "/favicon.ico") {
      outgoing.writeHead(204).end();
      return;
    }
    const headers = new Headers();
    for (const name of ["origin", "content-type"]) {
      const value = incoming.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    const method = incoming.method ?? "GET";
    const body = method === "POST" ? await readBody(incoming) : undefined;
    if (body === null) {
      outgoing.writeHead(413).end();
      return;
    }
    const response = await app(new Request(url, { headers, method, body }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500).end();
  }
});

server.on("close", () => game[Symbol.dispose]());
server.listen(port, "127.0.0.1", () => {
  const listening = server.address();
  if (listening && typeof listening === "object") {
    console.log(`文字跑团已启动 http://127.0.0.1:${listening.port}`);
  }
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.close());
