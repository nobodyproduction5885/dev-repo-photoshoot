/** Authentication adapter for historical QA routines which use global fetch.
 * It never disables server authentication and never forwards a token to another
 * origin. Run only in a dedicated, serialized QA process; restoration is required.
 */
export function authenticatedQaFetch(endpoint, implementation = globalThis.fetch) {
  if (!endpoint || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(endpoint.origin) || Number(new URL(endpoint.origin).port) > 65535 || !/^[a-f0-9]{64}$/.test(endpoint.token) || typeof endpoint.instanceId !== "string") throw new Error("Invalid isolated QA authority identity.");
  return async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== endpoint.origin || !url.pathname.startsWith("/api/")) return implementation(input, options);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    for (const [name, value] of new Headers(options?.headers)) headers.set(name, value);
    headers.set("authorization", "Bearer " + endpoint.token);
    headers.set("x-photoshoot-instance", endpoint.instanceId);
    return implementation(input, { ...options, headers, redirect: "error" });
  };
}
let active = false;
export async function withQaAuthority(endpoint, action) {
  if (active) throw new Error("QA transport must be used serially in its dedicated process.");
  const original = globalThis.fetch;
  const authenticated = authenticatedQaFetch(endpoint, original);
  active = true; globalThis.fetch = authenticated;
  try { return await action(); }
  finally { globalThis.fetch = original; active = false; }
}
