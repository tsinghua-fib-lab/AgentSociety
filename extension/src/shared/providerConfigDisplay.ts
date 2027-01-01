export function formatQuota(value: string, locale: string): string {
  const amount = /^(\$?)(-?\d+(?:\.\d+)?)(.*)$/.exec(value);
  if (!amount || !/^(?:\s*[a-z%¥€]+)?$/i.test(amount[3])) { return value; }
  const number = Number(amount[2]);
  if (!Number.isFinite(number) || (number !== 0 && Math.abs(number) < 0.000001)) { return value; }
  const decimals = amount[2].split('.')[1]?.length ?? 0;
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: Math.min(decimals, 2),
    maximumFractionDigits: number && Math.abs(number) < 0.01 ? 6 : 2,
  }).format(number);
  return amount[1] + formatted + amount[3];
}

export function formatQuotaWithUnit(raw: string, locale: string, unit?: string): string {
  const value = formatQuota(raw, locale);
  if (!unit || value === '—' || value.includes(unit) || (unit === 'USD' && value.startsWith('$'))) {
    return value;
  }
  return unit === '%' ? `${value}%` : `${value} ${unit}`;
}
