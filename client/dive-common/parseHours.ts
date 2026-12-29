/** A time limit field's hours: null when empty (no limit entered), undefined when invalid. */
export default function parseHours(value: string | number | null): number | null | undefined {
  if (value === null || value === '') return null;
  const hours = Number(value);
  return hours > 0 && Number.isFinite(hours) ? hours : undefined;
}
