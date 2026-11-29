# Quill workspace

Quill is a daily email tool for people who need to move conversations forward. The inbox stays visible while users see what needs a reply, what they owe, and what can wait.

## Audit

The original desktop and phone views used similar visual weight for navigation, mail, and utility actions. The Brief, Loops, and Triage occupied separate destinations, and the reader put common actions below the email body. Keep the fast virtualized inbox, keyboard access, accurate thread detail, and touch-size controls.

## Direction

Use the structure of a mail sorting desk. The signature is the **Up next** strip above the actual messages, with a direct action for each conversation. Expand it in place to see the full queue. Selecting a source opens the same reader used by the inbox. The first screen contains actual mail and commitments.

| Role           | Dark      | Light     |
| -------------- | --------- | --------- |
| Background     | `#131826` | `#f2f3f9` |
| Inbox surface  | `#191e2e` | `#f9faff` |
| Main ink       | `#f1f3ff` | `#21263d` |
| Selection      | `#282e4d` | `#e9eaff` |
| Primary action | `#b5adff` | `#5546bc` |
| Due signal     | `#ffcb9b` | `#8b491a` |

Inter remains the body face for scanability. Use 12, 14, 17, 23, and 32 px for metadata, controls, queue titles, inbox title, and conversation title. Set dates and counts in tabular numerals. Use 4 px spacing increments, flat dividers for lists, and restrained corners for controls. Use a 140 ms color transition and respect reduced motion.

Desktop pairs a compact mailbox rail and virtualized inbox with a persistent reader. On narrow screens the reader opens from the inbox and exposes the same actions without horizontal scrolling.

```text
 Mailboxes       Inbox       Command      Conversation
 Compose         Search                   Subject
 Accounts        Up next                 Reply   Snooze   Archive
 Folders         Next item   Draft        Related commitment
                 ─────────────────        Message history
                 Mail rows
```

```text
 Phone                  Conversation
 Inbox     Compose      Back
 Search                 Subject
 Up next   View all     Reply  Snooze  Archive
 Inbox rows             Related commitment
 Inbox · Search · Mail  Message history
```

Copy is direct, calm, and specific. “Draft follow-up” names the action; “Clear from Quill inbox” describes what happens. Priority never relies on color alone.

- Associate work with its source message and keep the inbox position while opening it.
- Place the next action alongside each item. A date or status earns its space by changing how the item is handled.
- Keep the command palette and full assistant views as secondary paths for settings and detailed review.

## Visual and interaction review

Reviewed demo inbox captures at 1440 × 900, 834 × 1194, 390 × 844, and
320 × 690. The tablet gained a two-pane reader after the first review.
The expanded queue groups lower-priority replies and follow-ups under
disclosure controls to keep the next task in view. The reader uses text
labels for actions, signals due status with both words and color, and shows
reply controls ahead of the message history. The sign-in screen uses the
same colors and the queue’s left-edge selection treatment.
