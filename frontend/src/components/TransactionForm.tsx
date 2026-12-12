import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { api, type Budget, type MonthResponse, type Suggestion, type Transaction, type TransactionInput } from "../api";
import { MONTH_NAMES, defaultDateFor } from "../dates";
import { amountInput, centsToInput, formatCents, parseMoney } from "../money";
import { ChevronDown, ChevronUp, CloseIcon, Trash } from "./Icons";
import ItemPicker from "./ItemPicker";
import { addSplitLine, moveBlankSafe, picksError, removePick, replacePick, type Pick, type Target } from "./splitPicks";
import { useLockBodyScroll } from "../scrollLock";
import { moveTarget } from "./monthSwitch";
import { isBankImported } from "./budgetLookup";

// The Add / Edit transaction popup:
// Expense|Income switch, amount, date + merchant (with the bank's own wording under it), account,
// "Budget Items" (pick one; "+ Split" under it adds a line to split it), More Options (Check #, Note), then
// Delete · Cancel · Save Changes.

export interface FormPreset {
  type?: "expense" | "income";
  target?: Target;
}

interface Props {
  budget: Budget;
  existing?: Transaction;
  preset?: FormPreset;
  onSaved: () => void;
  onCancel: () => void;
}

interface AccountOption {
  accountId: string;
  label: string; // "High Yield Spending *4986"
}

const suggestionTarget = (s: Suggestion | null | undefined): Target =>
  !s ? "" : s.lineItemId ? `l:${s.lineItemId}` : s.incomeItemId ? `i:${s.incomeItemId}` : "";

const targetOf = (s: { lineItemId: number | null; incomeItemId: number | null }): Target =>
  s.lineItemId ? `l:${s.lineItemId}` : s.incomeItemId ? `i:${s.incomeItemId}` : "";

const splitFor = (target: Target, amountCents: number) => {
  const [kind, id] = target.split(":");
  return kind === "l" ? { lineItemId: Number(id), amountCents } : { incomeItemId: Number(id), amountCents };
};

// "3328.81" -> "$3,328.81" for the amount box when it isn't being typed in
const pretty = (text: string) => {
  const c = parseMoney(text);
  return c ? formatCents(c) : text;
};

let nextKey = 1;

export default function TransactionForm({ budget, existing, preset, onSaved, onCancel }: Props) {
  const ym = { year: budget.year, month: budget.month };
  const existingTargets = existing?.splits.map(targetOf).filter(Boolean) ?? [];

  const [type, setType] = useState<"expense" | "income">(existing?.type ?? preset?.type ?? "expense");
  const [amount, setAmount] = useState(existing ? formatCents(existing.amountCents) : "");
  const [date, setDate] = useState(existing?.date ?? defaultDateFor(ym));
  const [merchant, setMerchant] = useState(existing?.merchant ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const [checkNumber, setCheckNumber] = useState(existing?.checkNumber ?? "");
  const [accountId, setAccountId] = useState(existing?.plaidAccountId ?? "");
  const bankImported = isBankImported(existing);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [moreOpen, setMoreOpen] = useState(!!(existing?.note || existing?.checkNumber));

  // Starting item(s): the transaction's own, else the item it was opened from, else last time's
  // (history), else the AI's guess
  const initialTarget: Target = preset?.target ?? suggestionTarget(existing?.suggestion) ?? "";
  const aiTarget = !initialTarget && existingTargets.length === 0 ? suggestionTarget(existing?.aiSuggestion) : "";
  const [picks, setPicks] = useState<Pick[]>(
    existing && existing.splits.length > 0
      ? existing.splits.map((s) => ({ key: nextKey++, target: targetOf(s), amount: centsToInput(s.amountCents) }))
      : initialTarget || aiTarget
        ? [{ key: nextKey++, target: initialTarget || aiTarget, amount: "" }]
        : []
  );
  // Once the user picks items themselves, stop auto-picking from merchant history
  const [touched, setTouched] = useState(existingTargets.length > 0 || !!preset?.target);
  const [autoNote, setAutoNote] = useState<{ name: string; source: "history" | "ai" } | null>(
    existingTargets.length === 0 && existing?.suggestion
      ? { name: existing.suggestion.itemName, source: "history" }
      : existingTargets.length === 0 && aiTarget && existing?.aiSuggestion
        ? { name: existing.aiSuggestion.itemName, source: "ai" }
        : null
  );
  const [merchantOptions, setMerchantOptions] = useState<string[]>([]);
  // Which line's item list is open: a pick's key, 0 for the picker with nothing picked yet, null for none
  const [openLine, setOpenLine] = useState<number | null>(null);
  const pickerOpen = openLine !== null;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useLockBodyScroll(); // the page behind stays put while this is open

  // The month the item choices come from: the transaction date's month, which can be another month
  // than the one open (e.g. end-of-month income meant for next month's budget). Moving the date to
  // another month moves the picks to that month's items with the same names.
  const [itemBudget, setItemBudget] = useState<Budget>(budget);
  const [missingMonth, setMissingMonth] = useState(""); // "December 2026" when that month isn't set up
  useEffect(() => {
    const [y, m] = date.split("-").map(Number);
    if (!y || !m) return;
    const from = itemBudget;
    if (y === from.year && m === from.month && !missingMonth) return;
    const moveTo = (to: Budget) => {
      setMissingMonth("");
      setItemBudget(to);
      setPicks((cur) => moveBlankSafe(cur, (t) => moveTarget(t, from, to)));
    };
    if (y === budget.year && m === budget.month) return moveTo(budget);
    let stale = false;
    api<MonthResponse>("GET", `/api/months/${y}/${m}`)
      .then((res) => {
        if (stale) return;
        if (res.exists) return moveTo(res);
        setMissingMonth(`${MONTH_NAMES[m - 1]} ${y}`);
        setPicks([]);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  // Connected bank accounts for the account box
  useEffect(() => {
    api<{ institutions: { accounts: { accountId: string; name: string; mask: string | null }[] }[]; manual: { key: string; name: string }[] }>("GET", "/api/accounts")
      .then((d) =>
        setAccounts([
          ...d.institutions.flatMap((i) => i.accounts.map((a) => ({ accountId: a.accountId, label: `${a.name}${a.mask ? ` *${a.mask}` : ""}` }))),
          ...d.manual.map((m) => ({ accountId: m.key, label: m.name })),
        ])
      )
      .catch(() => setAccounts([]));
  }, []);

  // Autocomplete merchants you've used before
  useEffect(() => {
    const q = merchant.trim();
    const timer = setTimeout(() => {
      api<string[]>("GET", `/api/merchants?q=${encodeURIComponent(q)}&limit=8`)
        .then((list) => setMerchantOptions(list.filter((m) => m !== merchant)))
        .catch(() => setMerchantOptions([]));
    }, 150);
    return () => clearTimeout(timer);
  }, [merchant]);

  // Pick the item this merchant went to last time (until the user picks one themselves)
  useEffect(() => {
    if (touched || picks.length > 1 || merchant.trim().length < 2) return;
    const timer = setTimeout(() => {
      const cents = parseMoney(amount);
      api<{ suggestion: Suggestion | null }>("GET", `/api/transactions/suggest?merchant=${encodeURIComponent(merchant)}&date=${date}&type=${type}${cents ? `&amountCents=${cents}` : ""}`)
        .then(({ suggestion }) => {
          if (!suggestion) return;
          // Same line key, so an item list that's open stays open
          setPicks((cur) => replacePick(cur.slice(0, 1), cur[0]?.key ?? null, suggestionTarget(suggestion), () => nextKey++));
          setAutoNote({ name: suggestion.itemName, source: "history" });
        })
        .catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchant, date, type, touched]);

  // Esc closes (the item list first, if it's open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (pickerOpen) setOpenLine(null);
      else onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pickerOpen, onCancel]);

  useEffect(() => setError(""), [amount, picks, type, merchant]);

  const totalCents = parseMoney(amount);
  const splitting = picks.length > 1;
  const splitSum = picks.reduce((t, p) => t + (parseMoney(p.amount) ?? 0), 0);
  const leftToSplit = (totalCents ?? 0) - splitSum;

  // Item choices, grouped like the budget. Expenses go to budget items. Income goes to income items,
  // or to a budget item as money back (a refund, or the incoming side of a transfer into a fund).
  const groups = useMemo(() => {
    const favs = itemBudget.groups.flatMap((g) => g.items.filter((i) => i.favorite)).map((i) => ({ value: `l:${i.id}`, name: i.name }));
    const list = [
      ...(favs.length ? [{ label: "★ Favorites", items: favs }] : []),
      ...itemBudget.groups.map((g) => ({ label: g.name, items: g.items.map((i) => ({ value: `l:${i.id}`, name: i.name })) })),
    ];
    return type === "income" ? [{ label: "Income", items: itemBudget.income.map((i) => ({ value: `i:${i.id}`, name: i.name })) }, ...list] : list;
  }, [itemBudget, type]);
  const nameOf = (t: Target) => groups.flatMap((g) => g.items).find((i) => i.value === t)?.name ?? "";
  function pickItem(key: number | null, t: Target) {
    setTouched(true);
    setAutoNote(null);
    setPicks((cur) => replacePick(cur, key, t, () => nextKey++));
  }

  function startSplit() {
    const next = addSplitLine(picks, totalCents ? centsToInput(totalCents) : "", () => nextKey++);
    setTouched(true);
    setAutoNote(null);
    setPicks(next);
    setOpenLine(next[next.length - 1].key); // open the new line's list straight away
  }

  function switchType(t: "expense" | "income") {
    if (t === type) return;
    setType(t);
    // Expenses can't go to income items, so drop those picks (budget items are fine either way)
    if (t === "expense")
      setPicks((cur) => {
        const kept = cur.filter((p) => !p.target.startsWith("i:"));
        return kept.length === 1 ? (kept[0].target ? [{ ...kept[0], amount: "" }] : []) : kept;
      });
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setError("");
    if (!totalCents) return setError("Enter an amount");
    if (!merchant.trim()) return setError("Enter where the money went (or came from)");

    const pickProblem = picksError(picks);
    if (pickProblem) return setError(pickProblem);

    let splits: TransactionInput["splits"] = [];
    if (splitting) {
      for (const p of picks) {
        const c = parseMoney(p.amount);
        if (!c) return setError(`Enter an amount for ${nameOf(p.target) || "each split"}`);
        splits.push(splitFor(p.target, c));
      }
      if (leftToSplit !== 0) return setError(`The items must add up to ${formatCents(totalCents)}`);
    } else if (picks[0]) {
      splits = [splitFor(picks[0].target, totalCents)];
    }

    const body: TransactionInput = {
      date,
      merchant: merchant.trim(),
      amountCents: totalCents,
      type,
      note: note.trim() || null,
      checkNumber: checkNumber.trim() || null,
      plaidAccountId: accountId || null,
      splits,
    };
    setBusy(true);
    try {
      if (existing) await api("PUT", `/api/transactions/${existing.id}`, body);
      else await api("POST", "/api/transactions", body);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setBusy(true);
    try {
      await api("DELETE", `/api/transactions/${existing.id}`);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const box = "w-full rounded-lg border border-muted/60 bg-white px-4 py-3 text-base outline-none focus:border-action focus:ring-2 focus:ring-action/15";
  const kind = type === "income" ? "Income" : "Expense";
  const title = `${existing ? "Edit" : "Add"} ${kind}`;
  const accountKnown = !accountId || accounts.some((a) => a.accountId === accountId);

  // Drawn at the top of the page (a portal) so it covers the menu and headers too
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-ink/40 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[94vh] w-full max-w-[30rem] flex-col overflow-hidden rounded-t-2xl bg-white shadow-[0_12px_40px_rgba(31,36,38,0.3)] sm:rounded-2xl"
      >
        <header className={`relative flex items-center justify-center px-12 py-5 ${type === "income" ? "bg-success-subtle" : "bg-page"}`}>
          <h2 className="text-xl font-bold">{title}</h2>
          <button type="button" onClick={onCancel} aria-label="Close" className="absolute right-4 top-1/2 -translate-y-1/2 rounded p-1.5 text-subtle hover:bg-white/70 hover:text-ink">
            <CloseIcon />
          </button>
        </header>

        <form onSubmit={submit} aria-label={existing ? "Edit transaction" : "Add transaction"} className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-col gap-4 overflow-y-auto overscroll-contain px-6 pb-4 pt-5">
            {/* Expense / Income */}
            <div role="radiogroup" aria-label="Transaction type" className="flex rounded-lg bg-page p-1">
              {(["expense", "income"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={type === t}
                  onClick={() => switchType(t)}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-md py-2 font-semibold ${type === t ? "bg-white text-ink shadow-sm" : "text-subtle hover:text-ink"}`}
                >
                  <span aria-hidden className="text-lg leading-none">{t === "expense" ? "−" : "+"}</span>
                  {t === "expense" ? "Expense" : "Income"}
                </button>
              ))}
            </div>

            <label className="block font-bold">
              Amount
              <input
                autoFocus={!existing}
                inputMode="decimal"
                autoComplete="off"
                placeholder="$0.00"
                value={amount}
                onChange={(e) => setAmount(amountInput(e.target.value))}
                onFocus={(e) => {
                  const c = parseMoney(amount);
                  if (c) setAmount(centsToInput(c));
                  requestAnimationFrame(() => e.target.select());
                }}
                onBlur={() => setAmount((a) => pretty(a))}
                className={`${box} tabular mt-2 font-normal`}
              />
            </label>

            <div className="grid grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)] gap-3">
              <input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} className={box} required />
              <div className="min-w-0">
                <input
                  aria-label="Merchant"
                  list="merchant-options"
                  autoComplete="off"
                  value={merchant}
                  onChange={(e) => setMerchant(e.target.value)}
                  placeholder={type === "income" ? "Where's it from?" : "Where'd you spend it?"}
                  className={box}
                />
                <datalist id="merchant-options">
                  {merchantOptions.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                {existing?.originalDescription && <p className="mt-1 break-words px-1 text-xs text-subtle">{existing.originalDescription}</p>}
              </div>
            </div>

            <div className="relative">
              {/* A bank-imported transaction stays on the account it came from */}
              <select
                aria-label="Account"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                disabled={bankImported}
                title={bankImported ? "From your bank, so the account can't be changed" : undefined}
                className={`${box} appearance-none pr-10 ${accountId ? "" : "text-subtle"} disabled:cursor-not-allowed disabled:bg-[#f4f6f6] disabled:text-ink`}
              >
                <option value="">{accounts.length ? "No account" : "No bank accounts connected"}</option>
                {!accountKnown && <option value={accountId}>{existing?.account ? `${existing.account.name}${existing.account.mask ? ` *${existing.account.mask}` : ""}` : "Disconnected account"}</option>}
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId}>
                    {a.label}
                  </option>
                ))}
              </select>
              {!bankImported && <ChevronDown className="pointer-events-none absolute right-4 top-1/2 size-5 -translate-y-1/2 text-subtle" />}
              {bankImported && <p className="mt-1 px-1 text-xs text-subtle">From your bank, so the account can't be changed.</p>}
            </div>

            {/* Budget Items: pick one; "+ Split" below adds another line */}
            <div>
              <span id="budget-items-label" className="block font-bold">
                Budget Items
              </span>
              {!splitting && (
                <div className="mt-2">
                  <ItemPicker
                    groups={groups}
                    value={picks[0]?.target ?? ""}
                    placeholder="Choose Budget Item"
                    label="Budget item"
                    open={openLine === (picks[0]?.key ?? 0)}
                    onOpenChange={(o) => setOpenLine(o ? (picks[0]?.key ?? 0) : null)}
                    onPick={(t) => pickItem(picks[0]?.key ?? null, t)}
                    incomeNote={type === "income"}
                  />
                  {picks[0]?.target && (
                    <button type="button" onClick={startSplit} className="mt-1.5 rounded px-1 text-sm font-semibold text-action hover:underline">
                      + Split
                    </button>
                  )}
                </div>
              )}

              {missingMonth && (
                <p role="status" className="mt-1.5 text-sm text-subtle">
                  {missingMonth} isn't set up yet, so this will be saved unassigned. Set up that month to pick its items.
                </p>
              )}
              {autoNote && picks.length === 1 && (
                <p role="status" className={`mt-1.5 text-sm ${autoNote.source === "ai" ? "text-[#6a3de8]" : "text-success"}`}>
                  {autoNote.source === "ai" ? (
                    <>
                      ✦ Suggested by AI: <strong>{autoNote.name}</strong>. Check it before saving.
                    </>
                  ) : (
                    <>
                      Picked <strong>{autoNote.name}</strong> based on last time.
                    </>
                  )}
                </p>
              )}
              {!splitting && picks[0] && type === "income" && picks[0].target.startsWith("l:") && (
                <p className="mt-1.5 text-sm text-subtle">Counts as money back on this item, like a refund or a transfer back into a fund. It lowers what's spent; it isn't income.</p>
              )}

              {/* Splitting: one line per item, each with its own amount */}
              {splitting && (
                <div className="mt-2 flex flex-col gap-2">
                  {picks.map((p, n) => (
                    <div key={p.key} className="flex items-start gap-2">
                      <ItemPicker
                        groups={groups}
                        value={p.target}
                        placeholder="Choose an item for this split"
                        label={`Budget item for split ${n + 1}`}
                        open={openLine === p.key}
                        onOpenChange={(o) => setOpenLine(o ? p.key : null)}
                        onPick={(t) => pickItem(p.key, t)}
                        invalid={!p.target}
                        incomeNote={type === "income"}
                      />
                      <input
                        inputMode="decimal"
                        aria-label={`Amount for split ${n + 1}${p.target ? ` (${nameOf(p.target)})` : ""}`}
                        autoComplete="off"
                        placeholder="$0.00"
                        value={p.amount}
                        onChange={(e) => setPicks((all) => all.map((x) => (x.key === p.key ? { ...x, amount: amountInput(e.target.value) } : x)))}
                        className="tabular w-32 shrink-0 rounded-lg border border-muted/60 bg-white px-3 py-3 text-right outline-none focus:border-action focus:ring-2 focus:ring-action/15"
                      />
                      <button type="button" aria-label={`Remove split ${n + 1}`} onClick={() => setPicks((all) => removePick(all, p.key))} className="mt-2.5 rounded p-1 text-muted hover:text-error">
                        <Trash />
                      </button>
                    </div>
                  ))}
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" onClick={startSplit} className="rounded px-1 text-sm font-semibold text-action hover:underline">
                      + Add another split
                    </button>
                  <p role="status" className={`tabular text-right text-sm ${leftToSplit === 0 ? "text-success" : "text-error"}`}>
                    {leftToSplit === 0 ? "All assigned" : leftToSplit > 0 ? `${formatCents(leftToSplit)} left to assign` : `${formatCents(-leftToSplit)} too much`}
                  </p>
                  </div>
                </div>
              )}
            </div>

            {/* More Options */}
            <div>
              <button type="button" onClick={() => setMoreOpen((o) => !o)} aria-expanded={moreOpen} className="flex items-center gap-2 font-bold">
                More Options {moreOpen ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
              </button>
              {moreOpen && (
                <div className="mt-3 flex flex-col gap-4">
                  <label className="block font-bold">
                    Check #
                    <input aria-label="Check number" inputMode="numeric" placeholder="Check #" value={checkNumber} onChange={(e) => setCheckNumber(e.target.value)} className={`${box} mt-2 font-normal`} />
                  </label>
                  <label className="block font-bold">
                    Note
                    <textarea aria-label="Note" placeholder="Note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} className={`${box} mt-2 resize-y font-normal`} />
                  </label>
                </div>
              )}
            </div>

            {error && <p role="alert" className="rounded-lg bg-error-subtle px-3 py-2 text-sm text-error">{error}</p>}
          </div>

          <footer className="flex items-center gap-3 border-t border-line px-6 py-4">
            {existing && (
              <button
                type="button"
                disabled={busy}
                onClick={() => (confirmDelete ? remove() : setConfirmDelete(true))}
                onBlur={() => setConfirmDelete(false)}
                className={`rounded px-2 py-2 font-semibold ${confirmDelete ? "bg-error text-white" : "text-error hover:bg-error-subtle"}`}
              >
                {confirmDelete ? "Delete it" : "Delete"}
              </button>
            )}
            <span className="flex-1" />
            <button type="button" onClick={onCancel} className="rounded px-3 py-2 font-semibold text-action hover:bg-pressed">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="rounded-lg bg-primary px-6 py-3 font-semibold text-white hover:bg-primary-pressed disabled:opacity-60">
              {existing ? "Save Changes" : `Add ${kind}`}
            </button>
          </footer>
        </form>
      </div>
    </div>,
    document.body
  );
}
