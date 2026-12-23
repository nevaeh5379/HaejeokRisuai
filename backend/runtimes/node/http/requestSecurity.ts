import * as net from "net";

function firstHeaderValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return "";
}

function hostnameFromHostHeader(value?: string | null): string {
  const raw: string = (value ?? "").trim();
  if (!raw) return "";
  try {
    const hostname: string = new URL(`http://${raw}`).hostname.toLowerCase();
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
      return hostname.slice(1, -1);
    }
    return hostname;
  } catch {
    return "";
  }
}

function isLoopbackHostname(hostname?: string): boolean {
  const normalized: string = String(hostname || "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return true;
  }
  if (normalized === "::1") return true;
  return net.isIP(normalized) === 4 && normalized.startsWith("127.");
}

function isForwardedProtoSecure(headers: Headers): boolean {
  const forwardedProto: string = firstHeaderValue(
    headers.get("x-forwarded-proto"),
  )
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (forwardedProto === "https") return true;
  if (firstHeaderValue(headers.get("x-forwarded-ssl")).toLowerCase() === "on") {
    return true;
  }
  if (firstHeaderValue(headers.get("front-end-https")).toLowerCase() === "on") {
    return true;
  }
  if (firstHeaderValue(headers.get("x-url-scheme")).toLowerCase() === "https") {
    return true;
  }
  if (firstHeaderValue(headers.get("cf-visitor")).includes('"scheme":"https"')) {
    return true;
  }
  return /proto=https/i.test(firstHeaderValue(headers.get("forwarded")));
}

function isLoopbackAddress(address: string): boolean {
  const normalized = address.startsWith("::ffff:")
    ? address.slice("::ffff:".length)
    : address;
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "localhost"
  );
}

function isSecurePostgresConfigRequest(
  req: Request,
  remoteAddress?: string,
): boolean {
  if (new URL(req.url).protocol === "https:") return true;
  if (isForwardedProtoSecure(req.headers)) return true;
  if (isLoopbackAddress(remoteAddress || "")) return true;
  return isLoopbackHostname(hostnameFromHostHeader(req.headers.get("host")));
}

export {
  hostnameFromHostHeader,
  isLoopbackHostname,
  isSecurePostgresConfigRequest,
};