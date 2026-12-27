export class HttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function errorStatus(error: unknown): number {
  if (
    error
    && typeof error === "object"
    && "statusCode" in error
    && Number.isInteger((error as { statusCode?: unknown }).statusCode)
  ) {
    return Math.max(400, Math.min(599, Number((error as { statusCode: number }).statusCode)));
  }
  return 500;
}

export function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}
