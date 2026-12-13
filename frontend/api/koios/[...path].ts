export default async function handler(req: any, res: any) {
  const pathSegments = Array.isArray(req.query?.path)
    ? req.query.path.join("/")
    : typeof req.query?.path === "string"
      ? req.query.path
      : "";

  const url = new URL(`https://preprod.koios.rest/api/v1/${pathSegments}`);
  for (const [key, val] of Object.entries(req.query ?? {})) {
    if (key === "path") continue;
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
  const auth = typeof req.headers?.authorization === "string" ? req.headers.authorization.trim() : "";
  if (
    auth &&
    auth !== "Bearer" &&
    auth !== "Bearer undefined" &&
    auth !== "Bearer null"
  ) {
    headers["Authorization"] = auth;
  }

  const init: RequestInit = {
    method: req.method || "GET",
    headers,
  };

  if (req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined) {
    init.body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  }

  const upstream = await fetch(url.toString(), init);
  const text = await upstream.text();
  res.status(upstream.status);
  const ct = upstream.headers.get("content-type");
  if (ct) res.setHeader("Content-Type", ct);
  res.send(text);
}
