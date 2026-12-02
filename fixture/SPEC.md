# Parking fee spec (source of truth)

Implement `calculateFee(ticket)` in `src/fee.js`. It returns the fee as an
integer number of **agorot** (1 shekel = 100 agorot).

```js
calculateFee({
  entry: "2026-03-10T08:00:00+02:00", // ISO 8601 with explicit offset (Z or ±HH:MM)
  exit:  "2026-03-10T10:20:00+02:00",
  vehicle: "car",                     // "car" | "ev" | "motorcycle"
  coupons: ["FIRST_HOUR"],            // optional, default []
  lostTicket: false                   // optional, default false
})
```

If this spec and a test disagree, **the spec wins**.

## 1. Validation
- If `lostTicket` is true, skip every other rule and return `15000`.
  Coupons, times and vehicle are ignored (no errors are thrown for them).
- `vehicle` must be `car`, `ev` or `motorcycle`, otherwise throw `TypeError`.
- `entry` and `exit` must be ISO strings with an explicit offset (`Z` or `±HH:MM`),
  otherwise throw `TypeError`.
- If `exit` is before `entry`, throw `RangeError`.
- Any coupon other than `FIRST_HOUR` or `HALF` throws `Error` with message
  `UNKNOWN_COUPON`. Duplicate coupons count once.

## 2. Duration and blocks
- Duration in minutes = elapsed milliseconds / 60000, **rounded up**.
- Grace period: if duration is 15 minutes or less, the fee is `0`
  (coupons do not change this).
- Otherwise time is billed in 30-minute blocks, **rounded up**
  (31 minutes = 2 blocks). Block `k` starts at `entry + 30k minutes`.

## 3. Rates (agorot per block)

| Vehicle    | Day rate | Night rate | Cap per 24h window |
|------------|---------:|-----------:|-------------------:|
| car        |      700 |        400 |               9000 |
| ev         |      700 |        400 |               7000 |
| motorcycle |      345 |        175 |               4000 |

- A block is a **night** block if its start time, in local wall-clock time,
  is at or after 22:00 or before 06:00. Otherwise it is a day block.
- Local wall-clock time uses the UTC offset written in `entry`.

## 4. Daily cap
- Windows are consecutive 24-hour periods starting at `entry`
  (window 0 = [entry, entry+24h), window 1 = [entry+24h, entry+48h), ...).
- A block belongs to the window in which it starts.
- The sum of block prices in each window is capped at the vehicle's cap.

## 5. Coupons (applied in this order)
1. `FIRST_HOUR`: blocks 0 and 1 cost 0. Applied before the daily cap.
2. `HALF`: after caps, the total is halved and **rounded down** to a whole agora.

## 6. Output
Return the total as an integer (agorot).
