# Design

## The idea: a quiet wallet

This version is a plain wallet: it pays addresses. The design stays quiet,
with plain rows, generous spacing and one family for reading. The amount is
the loudest thing on any money screen.

The design was made for paying **people**, each with a generated mark called
the **seal**. That part returns with Paykit 0.2 ([PLAN.md](PLAN.md)). The
seal's rules are kept below.

## Tokens

### Color

| Name | Hex | Use |
|---|---|---|
| Paper | `#EEF1F4` | App background. A cool, slightly blue off-white, like airmail paper. |
| Sheet | `#FFFFFF` | Raised surfaces: sheets, inputs, the receive card. |
| Ink | `#18233A` | Primary text and primary buttons. A navy ink, not black. |
| Graphite | `#5D6778` | Secondary text, hints, inactive icons. |
| Rule | `#D5DBE3` | Dividers and input outlines. |
| Seal | `#3D3BBF` | The app's accent: focus rings, "Paste", spinners. Later also seals and link states. |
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
- Screen content is left aligned, with a 20 pt side margin. Only the receive
  card (QR) is centered.

## The seal

> **Kept, not shown.** The code is in `src/ui/seal/`, but no screen uses it
> today. It returns with the contact screens.

Every person has a seal: a circle filled with a 4×4 pattern of quarter-circle
tiles. Tile rotation and the two tile tones come from bytes of their Pubky
key, so the same person always gets the same seal on both phones. If the
person has a profile picture, it sits inside the seal ring.

The ring shows the link state:

| State | Ring |
|---|---|
| Not a contact | No ring. |
| Contact, linking | A dashed Seal-colored ring that rotates slowly while the handshake runs. It respects reduce motion. |
| Linked | A solid Seal ring, plus a small closed-envelope badge. |
| Peer unreachable or blocked | A Graphite dashed ring. |

The moment the ring closes, after both sides add each other, is the one
orchestrated animation: the dashes join into a solid ring over 400 ms with a
light haptic.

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
  You
    test funds        "Get test USD₮", faucets, your Ethereum address
    pubky             "Set up Pubky"; then your pubky, its connection, and
                      "Sign out of Pubky" after a confirmation
    recovery phrase   shown after a confirmation
    network details   servers, chain ids, token, WDK and Paykit versions

Modals
  Send      To (address) -> asset -> amount -> review fee -> sent
  Receive   asset picker, address and QR code, copy, share, explorer
  Scan      camera, a photo of a code, or paste -> Send

Pushed
  Activity detail   amount, status, address, fee, time, explorer link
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
│      Wallet        You       │
└──────────────────────────────┘
```

## Writing

- Name things the way a user would. SDK names stay out of the main UI.
  They appear in You > Network details, because this is a developer
  reference, and once on the Welcome screen, which says what the app shows.
- Error text never shows raw SDK messages or codes. Money screens use
  `sendErrorMessage` and `sendFailureFor` (`src/wallet/sendChecks.ts`).
- Errors say what happened and what to do: "Couldn't load Bitcoin history.
  We'll keep trying."
- If a send may have left, say so, and never offer to send again: "This may
  have been sent. Check Activity in a minute before you try again, so you
  don't pay twice."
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
  Card treatment is kept for the receive card and modals only.
- Type: monospace is limited to strings people compare character by
  character. Hyperlegible was chosen for address legibility, not as a style.
- Motion: screens animate only in response to a tap.
