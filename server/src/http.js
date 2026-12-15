export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS } });
}

export function preflight() {
  return new Response(null, { status: 204, headers: CORS });
}

export function errorResponse(err) {
  if (err instanceof HttpError) return json({ error_code: err.code, message: err.message }, err.status);
  console.error(err);
  return json({ error_code: "INTERNAL", message: "Internal error" }, 500);
}

export async function readJson(request, maxBytes = 16_384) {
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, "TOO_LARGE", "Request body too large");
  try { return text ? JSON.parse(text) : {}; } catch { throw new HttpError(400, "BAD_REQUEST", "Body must be JSON"); }
}

export function requireUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw new HttpError(400, "BAD_REQUEST", "url must be a string up to 2048 characters");
  let u;
  try { u = new URL(value); } catch { throw new HttpError(400, "BAD_REQUEST", "url is not a valid URL"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new HttpError(400, "BAD_REQUEST", "Only http and https URLs are supported");
  return u.href;
}
