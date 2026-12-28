// Journal system: the modal mission journal (L / Xbox View). While it is open the game clock
// stops through ctx.menu.open and the controller is captured (see src/journal.js).
import { createJournal } from "../journal.js";
import { ORDER } from "./order.js";

export function createJournalSystem() {
  return {
    name: "journal",
    order: ORDER.journal,
    init(ctx) {
      ctx.menu = { open: false };
      ctx.journal = createJournal({ root: ctx.root, mission: ctx.mission, ctx });
    },
    frame(ctx) {
      ctx.journal.update(ctx.clock.realDt);
    },
    dispose(ctx) {
      ctx.journal?.dispose();
    },
  };
}
