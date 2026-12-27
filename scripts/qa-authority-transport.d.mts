export interface QaAuthorityIdentity { origin: string; token: string; instanceId: string; }
export function authenticatedQaFetch(endpoint: QaAuthorityIdentity, implementation?: typeof fetch): typeof fetch;
export function withQaAuthority<T>(endpoint: QaAuthorityIdentity, action: () => Promise<T>): Promise<T>;
