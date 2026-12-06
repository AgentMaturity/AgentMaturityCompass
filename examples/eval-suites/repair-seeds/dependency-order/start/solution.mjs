export function orderDependencies(records) {
  return records.sort((a, b) => a.id.localeCompare(b.id)).map(record => record.id);
}
