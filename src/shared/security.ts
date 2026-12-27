import path from "node:path";
import { isRelativeTargetPath } from "./schema.js";
import type { TargetManifest } from "./types.js";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function assertSafeTargetUrl(value: string, target: TargetManifest): URL {
  if (target.kind !== "web") throw new Error("Web navigation requires a web target.");
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`Unsupported target protocol: ${url.protocol}`);
  }
  if (!target.allowRemote && !LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`Remote target '${url.hostname}' is blocked. Set target.allowRemote=true only for a trusted site.`);
  }
  if (url.username || url.password) {
    throw new Error("Credentials embedded in target URLs are not allowed.");
  }
  return url;
}

export function assertTargetOrigin(baseValue: string, candidateValue: string, target: TargetManifest): URL {
  const base = assertSafeTargetUrl(baseValue, target);
  const candidate = assertSafeTargetUrl(candidateValue, target);
  if (candidate.origin !== base.origin) {
    throw new Error(`Target navigation escaped the approved origin '${base.origin}' to '${candidate.origin}'.`);
  }
  return candidate;
}

export function resolveTargetUrl(baseValue: string, route: string, target: TargetManifest): URL {
  if (!isRelativeTargetPath(route)) throw new Error("Target route must be relative to the approved origin.");
  const base = assertSafeTargetUrl(baseValue, target);
  const candidate = new URL(route || "/", base);
  return assertTargetOrigin(base.toString(), candidate.toString(), target);
}

export function resolveInside(root: string, relative: string): string {
  const absoluteRoot = path.resolve(root);
  const resolved = path.resolve(absoluteRoot, relative);
  const relation = path.relative(absoluteRoot, resolved);
  if (relation === ".." || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
    throw new Error(`Path escapes project root: ${relative}`);
  }
  return resolved;
}

export function sanitizeId(value: string): string {
  const safe = value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!safe) throw new Error("A non-empty identifier is required.");
  return safe;
}
