import { FIRST, Slots } from "../../connect/slots.mjs";

/** Reproduce a full queue on demand without depending on the test machine's memory. */
class LimitedSlots extends Slots {
  constructor(most) {
    super({ total: most * 4 * 1024 ** 3, free: async () => 64 * 1024 ** 3 });
    this.limit = Math.max(FIRST, most);
  }

  get allowed() { return Math.min(this.limit, super.allowed); }
}

export const roomy = (most) => most === undefined
  ? new Slots({ total: 32 * 1024 ** 3, free: async () => 24 * 1024 ** 3 })
  : new LimitedSlots(most);
