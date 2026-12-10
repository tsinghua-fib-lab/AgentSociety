/** Parse a workspace sampling temperature, preserving an empty provider default. */
export function parseSamplingTemperature(raw?: string): number | undefined {
  const text = raw?.trim();
  if (!text) { return undefined; }
  const value = Number(text);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)
      || !Number.isFinite(value) || value < 0 || value > 2) {
    throw new RangeError('Sampling temperature must be a number between 0 and 2.');
  }
  return value;
}
