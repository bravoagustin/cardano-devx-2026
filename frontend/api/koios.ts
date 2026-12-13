function extractTargetPath(req: any): string {
  const fromQuery = req.query?.__koios_path;
  if (Array.isArray(fromQuery) && fromQuery.length > 0) {
    return fromQuery.join("/").replace(/^\/+/, "");
  }
  if (typeof fromQuery === "string" && fromQuery.length > 0) {
    return fromQuery.replace(/^\/+/, "");
  }
  const rawUrl = typeof req.url === "string" ? req.url : "";
  const pathname = rawUrl.split("?")[0] ?? "";
  return pathname.replace(/^\/api\/koios\/?/, "").replace(/^\/+/, "");
}

async function readRawBody(req: any): Promise<string | undefined> {
  if (req.body !== undefined && req.body !== null) {
    return typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  }
  if (typeof req[Symbol.asyncIterator] !== "function") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return undefined;
  return Buffer.concat(chunks).toString("utf8");
}

export default async function handler(req: any, res: any) {
  const targetPath = extractTargetPath(req);
  const url = new URL(`https://preprod.koios.rest/api/v1/${targetPath}`);

  for (const [key, val] of Object.entries(req.query ?? {})) {
    if (key === "__koios_path" || key === "path") continue;
    if (Array.isArray(val)) {
      for (const v of val) url.searchParams.append(key, String(v));
    } else if (val !== undefined) {
      url.searchParams.set(key, String(val));
    }
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (req.headers?.["content-type"]) {
    headers["Content-Type"] = String(req.headers["content-type"]);
  }
  const auth =
    typeof req.headers?.authorization === "string"
      ? req.headers.authorization.trim()
      : "";
  if (
    auth &&
    auth !== "Bearer" &&
    auth !== "Bearer undefined" &&
    auth !== "Bearer null"
  ) {
    headers["Authorization"] = auth;
  }

  const method = req.method || "GET";
  const init: RequestInit = { method, headers };

  if (method !== "GET" && method !== "HEAD") {
    const body = await readRawBody(req);
    if (body !== undefined) {
      init.body = body;
      if (!headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
    }
  }

  const upstream = await fetch(url.toString(), init);
  const text = await upstream.text();
  res.status(upstream.status);
  const ct = upstream.headers.get("content-type");
  if (ct) res.setHeader("Content-Type", ct);
  res.send(text);
}
