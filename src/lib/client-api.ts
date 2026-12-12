function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readApiBody(response: Response): Promise<Record<string, unknown> | null> {
  const body: unknown = await response.json().catch(() => null);
  return isRecord(body) ? body : null;
}

export async function readApiResponse<T>(
  response: Response,
  fallbackMessage: string
): Promise<T> {
  const data = await readApiBody(response);

  if (!response.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : `${fallbackMessage} (HTTP ${response.status}).`
    );
  }
  if (!data) {
    throw new Error(`${fallbackMessage} The server returned an invalid response.`);
  }
  return data as T;
}
