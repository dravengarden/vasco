export function lookup(records: Readonly<Record<string, string>>, key: string): string | undefined {
  return records[key.trim()];
}
