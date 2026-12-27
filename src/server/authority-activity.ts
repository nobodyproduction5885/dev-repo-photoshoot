/** Track admitted operations until their promises settle, not until a client
 * disconnects. This is lifecycle accounting, not a second execution engine. */
const active = new WeakMap<object, number>();
export function hasAuthorityWork(owner: object): boolean {
  return (active.get(owner) ?? 0) > 0;
}
export async function withAuthorityWork<T>(owner: object, action: () => T | PromiseLike<T>): Promise<T> {
  active.set(owner, (active.get(owner) ?? 0) + 1);
  try { return await action(); }
  finally {
    const remaining = (active.get(owner) ?? 1) - 1;
    if (remaining === 0) active.delete(owner);
    else active.set(owner, remaining);
  }
}
