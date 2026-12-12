import { describe, expect, it } from "vitest";
import { addSplitLine, moveBlankSafe, picksError, removePick, replacePick, type Pick } from "./splitPicks";

const keys = () => {
  let n = 100;
  return () => n++;
};
const line = (key: number, target: string, amount = ""): Pick => ({ key, target, amount });

describe("replacePick: choosing an item replaces, it never splits", () => {
  it("with nothing picked, makes the one line", () => {
    expect(replacePick([], null, "l:2", keys())).toEqual([line(100, "l:2")]);
  });
  it("on a single line, swaps the item instead of adding a second line", () => {
    expect(replacePick([line(1, "l:1")], 1, "l:2", keys())).toEqual([line(1, "l:2")]);
  });
  it("on a split, changes only that line and keeps its amount", () => {
    const before = [line(1, "l:1", "10.00"), line(2, "l:2", "5.00"), line(3, "l:3", "2.00")];
    expect(replacePick(before, 2, "l:9", keys())).toEqual([line(1, "l:1", "10.00"), line(2, "l:9", "5.00"), line(3, "l:3", "2.00")]);
  });
});

describe("addSplitLine: — Split — adds a blank line", () => {
  it("the first split gives line 1 the whole total and adds a blank line", () => {
    expect(addSplitLine([line(1, "l:1")], "45.00", keys())).toEqual([line(1, "l:1", "45.00"), line(100, "")]);
  });
  it("later splits add another blank line and leave amounts alone", () => {
    const before = [line(1, "l:1", "40.00"), line(2, "l:2", "5.00")];
    expect(addSplitLine(before, "45.00", keys())).toEqual([...before, line(100, "")]);
  });
  it("keeps an amount line 1 already has", () => {
    expect(addSplitLine([line(1, "l:1", "12.00")], "45.00", keys())[0].amount).toBe("12.00");
  });
});

describe("removePick", () => {
  it("removes just that line", () => {
    expect(removePick([line(1, "l:1", "1"), line(2, "l:2", "2"), line(3, "", "")], 3)).toEqual([line(1, "l:1", "1"), line(2, "l:2", "2")]);
  });
  it("removing the only filled line leaves nothing picked, not a blank line", () => {
    expect(removePick([line(1, "l:1", "45.00"), line(2, "")], 1)).toEqual([]);
  });
  it("down to one line, it's a normal item again: its amount is cleared", () => {
    expect(removePick([line(1, "l:1", "40.00"), line(2, "l:2", "5.00")], 2)).toEqual([line(1, "l:1")]);
  });
});

describe("picksError: a split must be complete before saving", () => {
  it("a blank split line is an error", () => {
    expect(picksError([line(1, "l:1", "1"), line(2, "")])).toBe("Pick a budget item for every line");
  });
  it("the same item on two lines is an error", () => {
    expect(picksError([line(1, "l:1", "1"), line(2, "l:1", "2")])).toBe("Each line needs a different budget item");
  });
  it("a complete split is fine", () => {
    expect(picksError([line(1, "l:1", "1"), line(2, "l:2", "2")])).toBeNull();
  });
  it("a single line (even unassigned) is never an error here", () => {
    expect(picksError([line(1, "")])).toBeNull();
    expect(picksError([])).toBeNull();
  });
});

describe("moveBlankSafe: moving the date to another month", () => {
  it("a split left with only a blank line becomes nothing picked", () => {
    expect(moveBlankSafe([line(1, "l:1", "45.00"), line(2, "")], () => "")).toEqual([]);
  });
  it("a split shrunk to one line is a normal item again: its amount is cleared", () => {
    expect(moveBlankSafe([line(1, "l:1", "40.00"), line(2, "l:2", "5.00")], (t) => (t === "l:1" ? "l:9" : ""))).toEqual([line(1, "l:9")]);
  });
  it("moves filled lines, keeps blank lines, drops lines with no match in the new month", () => {
    const move = (t: string) => (t === "l:1" ? "l:9" : "");
    expect(moveBlankSafe([line(1, "l:1", "3"), line(2, "", ""), line(3, "l:2", "4")], move)).toEqual([line(1, "l:9", "3"), line(2, "", "")]);
  });
});
