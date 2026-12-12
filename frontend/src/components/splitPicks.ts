// The budget item lines on the transaction form. Picking an item replaces the item on that line;
// a split only happens when "— Split —" is chosen, which adds a blank line that needs its own item.

export type Target = string; // "l:<lineItemId>" | "i:<incomeItemId>" | "" (a split line with no item yet)

export interface Pick {
  key: number;
  target: Target;
  amount: string; // used when splitting between several items
}

/** Put `target` on line `key` (or make the one line when there's none). Never adds a line. */
export function replacePick(picks: Pick[], key: number | null, target: Target, newKey: () => number): Pick[] {
  if (key === null || !picks.some((p) => p.key === key)) return [{ key: newKey(), target, amount: "" }];
  return picks.map((p) => (p.key === key ? { ...p, target } : p));
}

/** Add a blank split line. Starting a split, the first line gets the whole total (unless it has an amount). */
export function addSplitLine(picks: Pick[], totalInput: string, newKey: () => number): Pick[] {
  const lines = picks.length === 1 && !picks[0].amount ? [{ ...picks[0], amount: totalInput }] : picks;
  return [...lines, { key: newKey(), target: "", amount: "" }];
}

// After lines go away: one line left is a normal single item again (its split amount is cleared),
// and a lone blank line means nothing is picked
function settle(picks: Pick[]): Pick[] {
  if (picks.length !== 1) return picks;
  return picks[0].target ? [{ ...picks[0], amount: "" }] : [];
}

/** Remove a line. */
export function removePick(picks: Pick[], key: number): Pick[] {
  return settle(picks.filter((p) => p.key !== key));
}

/** What's stopping a split from being saved, or null. A single line is always fine here. */
export function picksError(picks: Pick[]): string | null {
  if (picks.length < 2) return null;
  if (picks.some((p) => !p.target)) return "Pick a budget item for every line";
  if (new Set(picks.map((p) => p.target)).size !== picks.length) return "Each line needs a different budget item";
  return null;
}

/** Move the lines to another month's items. Blank lines stay; lines with no match there are dropped. */
export function moveBlankSafe(picks: Pick[], move: (t: Target) => Target): Pick[] {
  const moved = picks.flatMap((p) => {
    if (!p.target) return [p];
    const target = move(p.target);
    return target ? [{ ...p, target }] : [];
  });
  return moved.length < picks.length ? settle(moved) : moved;
}
