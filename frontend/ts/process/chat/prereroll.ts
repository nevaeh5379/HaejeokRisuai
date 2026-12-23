const rerolls: { [key: string]: string[] | undefined } = {};
const rerollIndex: { [key: string]: number | undefined } = {};

export function Prereroll(genId: string) {
  const values = rerolls[genId];
  if (!values) return null;
  const index = (rerollIndex[genId] ?? 0) + 1;
  rerollIndex[genId] = index;
  return values[index] ?? null;
}
export function PreUnreroll(genId: string) {
  const values = rerolls[genId];
  if (!values) return null;
  const index = (rerollIndex[genId] ?? 0) - 1;
  if (index < 0) return null;

  rerollIndex[genId] = index;
  return values[index] ?? null;
}

export function addRerolls(genId: string, values: string[]) {
  rerolls[genId] = values;
  rerollIndex[genId] = 0;
}
