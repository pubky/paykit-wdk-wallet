# Design

## The idea: a quiet wallet

This is a plain wallet that pays addresses and **people**. The design stays
quiet, with plain rows, generous spacing and one family for reading. The amount
is the loudest thing on any money screen.

Each person has a generated mark called the **seal**. It is the one playful
part.

## Tokens

### Color

| Name | Hex | Use |
|---|---|---|
| Paper | `#EEF1F4` | App background. A cool, slightly blue off-white, like airmail paper. |
| Sheet | `#FFFFFF` | Raised surfaces: sheets, inputs, the receive card. |
| Ink | `#18233A` | Primary text and primary buttons. A navy ink, not black. |
| Graphite | `#5D6778` | Secondary text, hints, inactive icons. |
| Rule | `#D5DBE3` | Dividers and input outlines. |
| Seal | `#3D3BBF` | The app's accent: focus rings, "Paste", spinners, seals and their rings. |
| Tether | `#1F9D7A` | USD₮ only. |
| Amber | `#C98404` | Bitcoin only. |
| Alert | `#B42318` | Errors and destructive actions only. |

The asset colors are information, not decoration. They appear only next to
that asset: its dot and its amount. Seal is the only accent for the app
itself.

Dark mode is out of scope for the demo.

### Type

- **Bricolage Grotesque** (display): amounts and screen titles. Amounts are
  large, set at weight 600 with tight letter spacing. The amount is the
  headline of any money screen.
- **Atkinson Hyperlegible Next** (text): all body copy, buttons and labels. It
  was designed to keep confusable characters apart (`0/O`, `1/l/I`). That
  matters in a wallet.
- **Atkinson Hyperlegible Mono**: only for keys, addresses and transaction
  hashes. It is used because these strings are copied and compared character
  by character, not as a stylistic data label.

Scale (pt): 44 / 30 / 22 / 17 / 15 / 13. Body is 17 with 1.4 line height.
Sentence case everywhere. No all-caps labels and no tracked eyebrows.

### Shape and space

- Spacing on a 4 pt grid: 4, 8, 12, 16, 24, 32, 48.
- The radius follows hierarchy: sheets 20, buttons 14, inputs 12, chips are
  fully round. The seal is a circle.
- No drop shadows on rows. Sheets and modals get one soft, cool shadow
  (`#18233A` at 8%).
- Screen content is left aligned, with a 20 pt side margin. Only the two cards
  with a QR code are centered: Receive and My pubky.

## The seal

Every person has a seal: a circle filled with a 4×4 pattern of quarter-circle
tiles. Tile rotation and the two tile tones come from bytes of their Pubky
key, so the same person always gets the same seal on both phones. If the
person has a profile picture, it can sit inside the seal ring. No screen loads
pictures yet.

The ring shows the link state:

| State | Ring | What it means |
|---|---|---|
| No link to show, as on My pubky | No ring. | |
| Contact, linking | A dashed Seal-colored ring that rotates slowly. It respects reduce motion. | Their wallet has not accepted a message of ours yet. The words next to it: "Waiting for them to add you". |
| Linked | A solid Seal ring, plus a small closed-envelope badge. | Their wallet has accepted a message of ours at least once. |
| Peer unreachable or blocked | A Graphite dashed ring. | Not used yet: the app does not look this up. |

"Linked" is all that Paykit can tell. It does not prove that both sides have
each other as a contact today, and the ring stays closed if the other person
removes us later.

The moment the ring closes is the one orchestrated animation: the dashes join
into a solid ring over 400 ms with a light haptic.

## Screen map

```
Onboarding (stack)
  Welcome            "A testnet wallet for Bitcoin and USD₮."
  Your wallet        create a new wallet, restore from a phrase, or continue
                     with the wallet already on this device
  Recovery phrase    after creating: show the words, "I wrote it down"
  Ready              "You're ready", "Go to wallet"

Tabs
  Wallet
    balances: Bitcoin row, USD₮ row, ETH gas as a quiet line under USD₮
    "Get test USD₮" while the USD₮ balance is zero (Sepolia builds)
    actions: Send, Receive, Scan
    activity: on-chain transactions, newest first
  Contacts
    requests for you: who asks, and how much, while they are open
                      or may be paid already
    actions: Add contact, My pubky
    people: seal, name, "Waiting for them to add you" until linked
    without a pubky: one sentence and "Set up Pubky"
  You
    test funds        "Get test USD₮", faucets, your Ethereum address
    pubky             "Set up Pubky"; then your pubky, its connection, "Backed up
                      2m ago", and "Sign out of Pubky" after a confirmation
                      (a second one if there is no last backup)
                      "Use this phone" when another copy of the wallet took over
                      "Start over" when the backup cannot be restored
    recovery phrase   shown after a confirmation
    network details   servers, chain ids, token, WDK and Paykit versions

Modals
  Send      To (address) -> asset -> amount -> review fee -> sent
  Receive   asset picker, address and QR code, copy, share, explorer
  Scan      camera, a photo of a code, or paste -> Send, or Add contact
  Add contact   their pubky (paste or scan) -> name -> "Add contact"
  My pubky      seal, QR code, the key, share
  Ask           asset -> amount -> note -> "Ask"
  Pay           amount (only without a request, USD₮) -> review -> how it ended

Pushed
  Activity detail   amount, status, address, fee, time, explorer link
  Contact           seal, key, "Ask for money", "Pay", requests and payments with
                    them, name, remove
  Request           amount, how it stands, who, note; "Cancel request" on one you
                    sent, "Pay" and "Reject" on one you got, only "Pay"
                    (a warning comes first) if it may be paid already, with
                    "I paid this" and "I did not pay this" below it
  Set up Pubky      invite code -> "Create my pubky", or "I already have an
                    account" -> progress -> your pubky, "Done"
```

Wireframe of the wallet tab:

```
┌──────────────────────────────┐
│                     (Testnet)│
│ ● Bitcoin       0.00421 BTC  │  Amber dot
│ ● USD₮               250.00  │  Tether dot
│   gas 0.018 ETH              │  Graphite, small
│                              │
│ [ Send ] [ Receive ] [ Scan ]│  Ink filled, Sheet, Sheet
│                              │
│ Activity                     │
│ Received               +12.00│
│ USD₮, 2m ago                 │
│ Sent                   −0.001│
│ Bitcoin, pending             │
├──────────────────────────────┤
│   Wallet   Contacts   You    │
└──────────────────────────────┘
```

## Writing

- Name things the way a user would. SDK names stay out of the main UI.
  They appear in You > Network details, because this is a developer
  reference, and once on the Welcome screen, which says what the app shows.
- Error text never shows raw SDK messages or codes. Money screens use
  `sendErrorMessage` and `sendFailureFor` (`src/wallet/sendChecks.ts`).
  Requests and payments to contacts take every text from
  `src/features/contacts/paymentText.ts`.
- Errors say what happened and what to do: "Couldn't load Bitcoin history.
  We'll keep trying."
- If a send may have left, say so, and never offer to send again: "This may
  have been sent. Check Activity in a minute before you try again, so you
  don't pay twice." For a contact the app finds out by itself: "We do not know
  yet if this was sent. Do not pay again. We keep checking."
- Show each thing that the person agrees to as a sentence of its own, above one
  Pay button.
- Buttons say what happens: "Send 12 USD₮", "Get 1,000 test USD₮",
  "Close and check Activity".
- Call a fee a maximum when it is one: "Maximum network fee".
- Every screen with nothing to show offers the next action: "No activity
  yet. Receive some test funds to get started."
- Write status lines as sentences, not as fragments joined by a middle dot.
- Alert red means something went wrong, or that an action destroys
  something.
- Mark testnet clearly but quietly: one persistent "Testnet" chip in the
  header, never a scary banner.

## Review against generic defaults

- Palette: cool airmail paper and navy ink with one indigo accent. Asset
  colors are functional and scoped.
- Layout: rows and dividers instead of a grid of identical rounded cards.
  Card treatment is kept for the two QR cards and modals only.
- Type: monospace is limited to strings people compare character by
  character. Hyperlegible was chosen for address legibility, not as a style.
- Motion: screens animate only in response to a tap. The ring of a seal is the
  one exception.
