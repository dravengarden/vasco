// Known deviation: this can remove the last record.
export function prune<T>(records: readonly T[], count: number): readonly T[] {
  return records.slice(count);
}
