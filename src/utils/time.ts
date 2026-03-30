/** ISO 8601 UTC，后缀 Z */
export function nowUtcIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}
