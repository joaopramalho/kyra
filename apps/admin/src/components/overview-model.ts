export type VoiceDay = { day: number; calls: number; booked: number; seconds: number; failed: number };
export type CallFailure = { id: string; startedAt: string; transfer: boolean };
export type Metric = "calls" | "booked" | "hours" | "rate";

// One conversion per call, even when multiple visits are scheduled.
function summarize(days: VoiceDay[]) {
  const calls = days.reduce((n, d) => n + d.calls, 0);
  const booked = days.reduce((n, d) => n + d.booked, 0);
  return {
    calls, booked,
    hours: days.reduce((n, d) => n + d.seconds, 0) / 3600,
    rate: calls ? booked / calls : null,
    failed: days.reduce((n, d) => n + d.failed, 0),
  };
}

export function compareVoice(days: VoiceDay[], period: number, width = 1) {
  const slice = (start: number, end: number) => summarize(days.filter(d => d.day >= start && d.day < end));
  const current = slice(period, period * 2);
  const previous = slice(0, period);
  const points = Array.from({ length: Math.ceil(period / width) }, (_, i) => {
    const offset = i * width;
    const end = Math.min(period, offset + width);
    return { offset, now: slice(period + offset, period + end), before: slice(offset, end) };
  });
  return { current, previous, points };
}

export function estimateImpact(received: number, direct: number, fee: number, extras: number) {
  const cost = fee + extras;
  const net = received - direct - cost;
  return { net, cost, roi: cost > 0 ? net / cost : null };
}
