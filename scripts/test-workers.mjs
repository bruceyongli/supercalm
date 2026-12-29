// macOS reuses otherwise idle memory for its file cache. Low free bytes alone
// can serialize the entire browser suite even when the OS reports no pressure.
export function defaultTestWorkers({ cores, load, free, macPressure }) {
  if (cores <= 1 || load >= cores || macPressure === 'warning' || macPressure === 'critical') return 1;
  if (free < 1024 ** 3) return macPressure === 'normal' ? 2 : 1;
  return Math.min(4, cores);
}
