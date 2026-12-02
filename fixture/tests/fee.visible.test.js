import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateFee } from "../src/fee.js";

const t = (hm, day = "10") => `2026-03-${day}T${hm}:00+02:00`;

test("grace period: 15 minutes is free", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("08:15"), vehicle: "car" }), 0);
});

test("31 minutes rounds up to 2 blocks", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("08:31"), vehicle: "car" }), 1400);
});

test("car, 2h20m daytime", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("10:20"), vehicle: "car" }), 3500);
});

test("motorcycle, 1h daytime", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("09:00"), vehicle: "motorcycle" }), 690);
});

test("ev, 1h30m daytime", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("09:30"), vehicle: "ev" }), 2100);
});

test("night blocks use the night rate", () => {
  assert.equal(calculateFee({ entry: t("22:00"), exit: t("23:00"), vehicle: "car" }), 800);
});

test("car daily cap over 24 hours", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("08:00", "11"), vehicle: "car" }), 9000);
});

test("FIRST_HOUR coupon", () => {
  assert.equal(
    calculateFee({ entry: t("08:00"), exit: t("10:00"), vehicle: "car", coupons: ["FIRST_HOUR"] }),
    1400
  );
});

test("HALF coupon", () => {
  assert.equal(
    calculateFee({ entry: t("08:00"), exit: t("10:00"), vehicle: "car", coupons: ["HALF"] }),
    1400
  );
});

test("HALF coupon on a motorcycle short stay", () => {
  assert.equal(
    calculateFee({ entry: t("08:00"), exit: t("08:30"), vehicle: "motorcycle", coupons: ["HALF"] }),
    173
  );
});

test("lost ticket is a flat fee", () => {
  assert.equal(calculateFee({ entry: t("08:00"), exit: t("20:00"), vehicle: "car", lostTicket: true }), 15000);
});

test("exit before entry throws RangeError", () => {
  assert.throws(() => calculateFee({ entry: t("10:00"), exit: t("09:00"), vehicle: "car" }), RangeError);
});

test("unknown coupon throws", () => {
  assert.throws(
    () => calculateFee({ entry: t("08:00"), exit: t("09:00"), vehicle: "car", coupons: ["FREE_DAY"] }),
    { message: "UNKNOWN_COUPON" }
  );
});
