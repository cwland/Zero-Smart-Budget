// "What's new": one entry per version, newest first. Add an entry (and bump "version" in
// package.json) with each release; everyone sees it once after signing in, and any time from the
// version number in the bottom left.
export interface Release {
  version: string;
  date: string; // YYYY-MM-DD
  title?: string;
  changes: string[];
}

export const CHANGELOG: Release[] = [
  {
    version: "0.4.1",
    date: "2026-12-18",
    title: "Security fixes",
    changes: [
      "Fixed a serious bug: a specially written web address could skip the sign-in check and read budget data. Please update.",
      "An invite link can now only ever create one account, even if it's used twice at the same moment.",
      "Extra browser protections: the app can't be shown inside another website, and sign-in links aren't passed on to other sites.",
      "Updated the libraries that serve the app and send email, which had security fixes of their own.",
      "Sign-in lockouts can't be dodged by a device on your network pretending to be someone else, and sign-in answers no longer hint at which usernames exist.",
      "Each email address belongs to one person, invite and reset links stay out of the server's logs, and only the owner can use the development reset.",
    ],
  },
  {
    version: "0.4.0",
    date: "2026-12-17",
    title: "Work with your budget from Claude",
    changes: [
      "An MCP server lets Claude and other AI assistants read your budget and transactions, add transactions, and make everyday edits like putting a transaction on a budget item or changing a planned amount. Nothing can be deleted through it.",
      "New API key access, Read, add and edit, for an assistant that should help keep the budget up to date. Existing keys work as before.",
      "Server owners: the MCP server has its own port (4001, set with MCP_HOST_PORT) that serves only the AI endpoint, so it's the one port to publish. Limit it to your AI provider's addresses. See the README.",
    ],
  },
  {
    version: "0.3.5",
    date: "2026-12-12",
    changes: [
      "Splitting has its own button again: the budget item list only picks the item, and + Split under it starts a split. In a split, + Add another split adds more lines.",
    ],
  },
  {
    version: "0.3.4",
    date: "2026-12-12",
    changes: [
      "Over-budget emails now go out once a day at 6 AM and only list items that are still over then. If a charge lands on the wrong item, fix it before 6 AM and no alert is sent. Large-purchase, sign-in and bank alerts still come right away.",
      "Server owners: scheduled emails follow the server's time zone. Set TZ (for example TZ=America/New_York) on the container so 6 AM is your 6 AM.",
    ],
  },
  {
    version: "0.3.3",
    date: "2026-12-12",
    changes: [
      "Picking a different budget item on a transaction now replaces the old one instead of quietly splitting it. To split a transaction, open the item list and choose — Split — (just below the current item) to add another line. Each line needs its own item and amount, and you can add as many lines as you need.",
    ],
  },
  {
    version: "0.3.2",
    date: "2026-12-03",
    changes: [
      "Pending bank charges no longer count as spent until they post. Your budget, reports, over-budget and large-purchase emails, weekly check-in and monthly insights now wait for the final amount, so a gas station hold or a tip still being added won't set off an alert.",
      "The amount box on the transaction form now has a label and only accepts numbers.",
    ],
  },
  {
    version: "0.3.1",
    date: "2026-12-01",
    changes: [
      "A bank transaction you move to another month now stays there. Before, the next bank sync could put back the bank's date and send it back to unassigned.",
      "The Assigned and Deleted transaction tabs no longer show a count; New and Pending still do.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-11-26",
    changes: [
      "Transfer items: turn on Transfer item in a budget item's details for money you move between your own accounts. It stays in your budget but is left out of reports, alert emails and Month Wrap-Up, so a transfer planned at $0 no longer sends an over-budget email.",
      "A transaction's date can now be in another month, like a paycheck at the end of the month that belongs to next month's budget. Its budget item moves to the same-named item in that month.",
      "Transactions imported from your bank keep the account they came from; everything else about them can still be edited.",
    ],
  },
  {
    version: "0.2.0",
    date: "2026-10-29",
    title: "Zero Smart Budget",
    changes: [
      "New name and look: Zero Smart Budget, AI-Powered Zero-Based Budgeting, with open-source icons and our own wording.",
      "Passkeys: sign in with Touch ID, Face ID, Windows Hello or your phone. Add one in Settings › Security; your password still works. 1Password and your browser offer it as soon as the sign-in page opens.",
      "Sign in with OAuth / OpenID Connect (Authentik, Keycloak, Google…): set it up in Settings › Security, link your account, and optionally turn password sign-in off. If you're ever locked out, npm run auth:reset turns passwords back on.",
      "Settings › Logs: emails sent, AI and bank sync problems, refused API requests and scheduled tasks (backups, bank sync, notifications) in one list, with filters.",
      "Signed-in devices (one row per browser) with per-device sign out, and sign-in history for the last 60 days.",
      "Your email address is now required in Settings › Profile (password reset links and notifications go there).",
      "API keys now have an access type: Read only, Add transactions, or both. No key can change your plan or settings.",
      "Backups include your settings. Saved keys and passwords are encrypted with BACKUP_KEY, and a restore can use another server's key.",
      "AI: each service is checked when you save it; choose when it's used in Settings › Budget; backup AI services take over when one is down.",
      "On/off switches for Plaid, AI and API keys at the top of their Settings tabs. Off hides the settings and stops the feature (no bank syncing, no AI, every API key refused) but keeps your keys, banks and services for later.",
      "Email: an on/off switch, a Send test email pop-up, and notifications (Wrap-Up reminder, come-back nudge).",
      "Month Wrap-Up, savings goals with a target date, and an Accounts page with manual accounts and assets (counted in your total balance).",
      "Accounts: click an account to open its details on the side, under your Total Balance, where you can turn importing its transactions on or off.",
      "A bar at the top tells you when a newer version is released on GitHub, with its notes a click away. Dismiss it until the next one, or turn it off in Settings › Data › Updates.",
      "New look: five color themes (Harbor, Midnight & Coral, Plum & Amber, Terracotta & Sage, Slate & Rose). Pick one in Settings › Profile › Theme.",
      "New Reports page: Spending Totals, Spending Details, Monthly Income and Income vs. Spent, for this year, the past 3–12 months or any earlier year.",
      "More reports: Planned vs. Spent, Top Merchants, Savings Rate, Fund & Goal Progress, Unusual Spending (with an optional AI summary) and a Cash Flow Calendar. Every report downloads as a CSV.",
      "Emails now come in your theme's colors with the logo (Wrap-Up reminder, nudge, password reset, test emails). Each notification has Preview and Send a sample, and samples are marked [Test] in the subject.",
      "New Settings › Notifications tab with 9 more emails, each with its own switch: monthly summary (optionally with a few lines from AI), monthly insights (trends, plans that keep missing, subscription changes, wins and one focus), weekly check-in, over budget, goal milestones, large purchase, next month isn't set up, bank needs attention and new sign-in.",
      "Reports: This month and Last month in the period list, and a note when a period starts before your budget does.",
      "Shared access: invite people to your budget from Settings › Profile, as an Admin (everything but inviting people) or a User (the budget without the app's setup). Each person has their own sign-in, notifications and toss animation, and gets their own emails.",
      "New months made from suggested categories start with a fresh set of groups (Home, Food, Getting Around, Bills & Subscriptions…).",
      "Signing in always opens this month's budget. The version number (bottom left) shows these notes again.",
    ],
  },
  {
    version: "0.1.0",
    date: "2026-10-27",
    title: "First version",
    changes: [
      "A zero-based budget for each month: income, groups and items, planned versus spent, and copying a previous month.",
      "Transactions: add them yourself or sync them from your bank through Plaid; split them across items; Quick Assign suggests items from past spending.",
      "AI suggestions for transactions with no history to learn from.",
      "Sinking funds, exports (JSON and CSV) and daily backups.",
      "One account with a password, and API keys for other apps.",
    ],
  },
];

// "0.10.0" > "0.9.2"
export function isNewer(a: string, b: string | null | undefined) {
  if (!b) return true;
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}
