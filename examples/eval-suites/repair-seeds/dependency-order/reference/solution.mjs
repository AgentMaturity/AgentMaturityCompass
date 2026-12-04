export function orderDependencies(records) {
  if (!Array.isArray(records)) throw new TypeError("records must be an array");
  const seen = new Set();
  const needs = records.map((record) => {
    if (record === null || typeof record !== "object" || Array.isArray(record)) throw new TypeError("each record is an object");
    const { id, dependsOn } = record;
    if (typeof id !== "string" || id === "") throw new TypeError("each record has a nonempty string id");
    if (!Array.isArray(dependsOn) || !dependsOn.every((dep) => typeof dep === "string" && dep !== "")) throw new TypeError("dependsOn is an array of nonempty strings");
    if (seen.has(id)) throw new TypeError(`duplicate id ${id}`);
    seen.add(id);
    return new Set(dependsOn);
  });
  for (const deps of needs) for (const dep of deps) if (!seen.has(dep)) throw new TypeError(`unknown dependency ${dep}`);
  const done = new Set(), order = [];
  while (order.length < records.length) {
    const next = records.findIndex((record, index) => !done.has(record.id) && [...needs[index]].every((dep) => done.has(dep)));
    if (next === -1) throw new RangeError("a cycle prevents ordering every record");
    done.add(records[next].id);
    order.push(records[next].id);
  }
  return order;
}
