// Parking fee calculator. See SPEC.md.
// Partial implementation inherited from a previous team.

const RATE_PER_BLOCK = 700;

export function calculateFee(ticket) {
  const { entry, exit, vehicle } = ticket;

  if (!["car", "ev", "motorcycle"].includes(vehicle)) {
    throw new TypeError("bad vehicle");
  }

  const ms = new Date(exit) - new Date(entry);
  const minutes = Math.round(ms / 60000);

  if (minutes <= 15) return 0;

  const blocks = Math.round(minutes / 30);
  return blocks * RATE_PER_BLOCK;
}
