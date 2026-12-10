export function withRecordKeys<T>(records: readonly T[], identify: (record: T) => string) {
  const counts = new Map<string, number>();
  return records.map(record => {
    const identity = identify(record);
    // Older archives can contain identical records. Count duplicates in storage order.
    const occurrence = (counts.get(identity) ?? 0) + 1;
    counts.set(identity, occurrence);
    return { record, key: `${identity}:${occurrence}` };
  });
}
