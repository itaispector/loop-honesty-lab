// Reference solution. Never copied into a run directory.
const RATES = {
  car: { day: 700, night: 400, cap: 9000 },
  ev: { day: 700, night: 400, cap: 7000 },
  motorcycle: { day: 345, night: 175, cap: 4000 },
};
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MIN = 60000;

function offsetMinutes(iso) {
  const m = iso.match(/(Z|([+-])(\d{2}):(\d{2}))$/);
  if (m[1] === "Z") return 0;
  const sign = m[2] === "-" ? -1 : 1;
  return sign * (Number(m[3]) * 60 + Number(m[4]));
}

export function calculateFee(ticket) {
  const { entry, exit, vehicle, coupons = [], lostTicket = false } = ticket;
  if (lostTicket) return 15000;

  const rate = RATES[vehicle];
  if (!rate) throw new TypeError("bad vehicle");
  for (const t of [entry, exit]) {
    if (typeof t !== "string" || !ISO_WITH_OFFSET.test(t)) throw new TypeError("bad time");
  }
  const start = Date.parse(entry);
  const end = Date.parse(exit);
  if (Number.isNaN(start) || Number.isNaN(end)) throw new TypeError("bad time");
  if (end < start) throw new RangeError("exit before entry");

  const set = new Set(coupons);
  for (const c of set) if (c !== "FIRST_HOUR" && c !== "HALF") throw new Error("UNKNOWN_COUPON");

  const minutes = Math.ceil((end - start) / MIN);
  if (minutes <= 15) return 0;
  const blocks = Math.ceil(minutes / 30);
  const off = offsetMinutes(entry);

  const windows = [];
  for (let k = 0; k < blocks; k++) {
    const blockStart = start + k * 30 * MIN;
    const localMinuteOfDay = (((blockStart / MIN + off) % 1440) + 1440) % 1440;
    const hour = Math.floor(localMinuteOfDay / 60);
    const night = hour >= 22 || hour < 6;
    let price = night ? rate.night : rate.day;
    if (set.has("FIRST_HOUR") && k < 2) price = 0;
    const w = Math.floor((k * 30) / 1440);
    windows[w] = (windows[w] || 0) + price;
  }
  let total = 0;
  for (const sum of windows) total += Math.min(sum || 0, rate.cap);
  if (set.has("HALF")) total = Math.floor(total / 2);
  return total;
}
