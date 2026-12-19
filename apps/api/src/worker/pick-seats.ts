export interface SeatPosition {
  seat_id: string;
  row_no: number;
  seat_no: number;
}

/**
 * Chooses `count` seats from the free ones: next to each other in one row when possible,
 * otherwise simply the first ones. Returns null when there are not enough.
 *
 * Among the adjacent blocks it takes the smallest one that fits, so a block of 6 is not
 * broken up for a pair while a block of 2 is available.
 */
export function pickSeats<T extends SeatPosition>(free: T[], count: number): T[] | null {
  if (free.length < count) return null;
  const sorted = [...free].sort((a, b) => a.row_no - b.row_no || a.seat_no - b.seat_no);

  const blocks: T[][] = [];
  for (const seat of sorted) {
    const block = blocks[blocks.length - 1];
    const previous = block?.[block.length - 1];
    if (previous && previous.row_no === seat.row_no && previous.seat_no + 1 === seat.seat_no) block.push(seat);
    else blocks.push([seat]);
  }

  const fitting = blocks.filter((b) => b.length >= count).sort((a, b) => a.length - b.length);
  return (fitting[0] ?? sorted).slice(0, count);
}
