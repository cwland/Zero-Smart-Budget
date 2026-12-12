import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "./Icons";
import type { Target } from "./splitPicks";

// One budget item picker on the transaction form: a button that opens a searchable list, grouped
// like the budget. Choosing an item replaces this line's item. "— Split —" (just below the picked
// item) adds another line to split the transaction; it's only offered once an item is picked.

export interface ItemGroup {
  label: string;
  items: { value: Target; name: string }[];
}

interface Props {
  groups: ItemGroup[];
  value: Target; // "" = nothing picked yet
  placeholder: string;
  label: string; // accessible name, e.g. "Budget item" or "Budget item for split 2"
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (t: Target) => void;
  onSplit?: () => void;
  invalid?: boolean; // a split line still waiting for its item
  incomeNote?: boolean; // income: non-Income groups are "money back"
}

const SPLIT = "— Split —";

export default function ItemPicker({ groups, value, placeholder, label, open, onOpenChange, onPick, onSplit, invalid, incomeNote }: Props) {
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const name = groups.flatMap((g) => g.items).find((i) => i.value === value)?.name ?? "";

  // Every word typed has to match the item or its group ("gro" finds Groceries; "housing" lists that group)
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return groups;
    return groups
      .map((g) => ({ ...g, items: g.items.filter((i) => words.every((w) => `${i.name} ${g.label}`.toLowerCase().includes(w))) }))
      .filter((g) => g.items.length);
  }, [groups, query]);
  const topMatch = query.trim() ? shown[0]?.items[0]?.value : undefined;
  // "— Split —" goes under the picked item, the first place it's listed (Favorites, if starred)
  const splitGroup = onSplit && value ? shown.find((g) => g.items.some((i) => i.value === value))?.label : undefined;

  useEffect(() => {
    if (!open) return setQuery("");
    // The list opens below the button: scroll the form so all of it shows, not just the search box
    const frame = requestAnimationFrame(() => listRef.current?.parentElement?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Close when clicking elsewhere
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onOpenChange(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, onOpenChange]);

  const pick = (t: Target) => {
    onPick(t);
    onOpenChange(false);
  };
  const row = "flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left hover:bg-pressed focus:bg-pressed focus:outline-none";

  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        onClick={() => onOpenChange(!open)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border bg-white px-4 py-3 text-left text-base outline-none focus:border-action focus:ring-2 focus:ring-action/15 ${invalid ? "border-error" : "border-muted/60"}`}
      >
        <span className={`min-w-0 truncate ${name ? "text-ink" : "text-subtle"}`}>{name || placeholder}</span>
        {open ? <ChevronUp className="size-5 shrink-0 text-subtle" /> : <ChevronDown className="size-5 shrink-0 text-subtle" />}
      </button>
      {open && (
        <div className="mt-1 flex flex-col overflow-hidden rounded-lg border border-line bg-white shadow-[0_8px_24px_rgba(31,36,38,0.18)]">
          <div className="border-b border-line p-2">
            <input
              type="search"
              autoFocus
              aria-label="Search budget items"
              placeholder="Type to search…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  // Esc clears the search first; a second Esc closes the list
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                } else if (e.key === "Enter") {
                  // Enter picks the top match (replacing this line's item) and closes the list
                  e.preventDefault();
                  if (topMatch) pick(topMatch);
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  listRef.current?.querySelector<HTMLButtonElement>("button[role=option]")?.focus();
                }
              }}
              className="w-full rounded-md border border-muted/50 bg-white px-3 py-2 text-base outline-none focus:border-action focus:ring-2 focus:ring-action/15"
            />
          </div>
          <div ref={listRef} role="listbox" aria-label="Budget items" className="max-h-72 overflow-y-auto overscroll-contain py-1">
            {shown.map((g) => (
              <div key={g.label}>
                <div className="sticky top-0 bg-page px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
                  {g.label}
                  {incomeNote && g.label !== "Income" && <span className="font-normal normal-case"> · money back</span>}
                </div>
                {g.items.map((i) => (
                  <Fragment key={g.label + i.value}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={i.value === value}
                      onClick={() => pick(i.value)}
                      className={`${row} ${topMatch === i.value && g === shown[0] ? "bg-pressed" : ""} ${i.value === value ? "font-semibold" : ""}`}
                    >
                      <span className="min-w-0 flex-1 truncate">{i.name}</span>
                    </button>
                    {i.value === value && g.label === splitGroup && (
                      <button
                        type="button"
                        role="option"
                        aria-selected={false}
                        onClick={() => {
                          onOpenChange(false);
                          onSplit?.();
                        }}
                        className={`${row} pl-8 italic text-action`}
                      >
                        {SPLIT}
                      </button>
                    )}
                  </Fragment>
                ))}
                {g.items.length === 0 && <p className="px-4 py-2 text-sm italic text-subtle">No items</p>}
              </div>
            ))}
            {shown.length === 0 && <p className="px-4 py-4 text-center text-sm text-subtle">No budget items match “{query.trim()}”</p>}
          </div>
          <div className="flex justify-end border-t border-line bg-white px-3 py-2">
            <button type="button" onClick={() => onOpenChange(false)} className="rounded px-3 py-1 text-sm font-semibold text-action hover:bg-pressed">
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
