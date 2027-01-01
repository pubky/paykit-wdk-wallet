# Run the wallet on Bitkit's regtest

This guide runs the wallet's Bitcoin side on Bitkit's staging regtest, the
network that a Bitkit iOS Debug build uses.

> **Addresses only for now.** In this version you can send to a Bitkit
> address, and Bitkit can send to this wallet's address. Paying Bitkit by
> pubky returns with Paykit 0.2 ([PLAN.md](PLAN.md)).

> **Not run on this version.** In November 2026 an earlier version synced
> with this Electrum server over TLS and showed a regtest address. Nobody
> has recorded that check, a deposit or a payment on this version.

## What changes in this mode

The switch is `EXPO_PUBLIC_BTC_CHAIN=bitkit-regtest`
([`src/config/btcChain.ts`](../src/config/btcChain.ts)). Leave it unset for
Mutinynet. Any other value stops the app at launch.

| | Default (Mutinynet) | `bitkit-regtest` |
|---|---|---|
| WDK network | `testnet` (tb1…) | `regtest` (bcrt1…) |
| Electrum | `tcp://electrum.mutinynet.com:50001` | `tls://electrs.bitkit.stag0.blocktank.to:9999` |
| Fee rates and block times (esplora) | `https://mutinynet.com/api` | `https://mempool.bitkit.stag0.blocktank.to/api` |
| Explorer | `https://mutinynet.com` | `https://mempool.bitkit.stag0.blocktank.to` |
| Blocks | every 30 seconds | only when someone mines one |
| Test bitcoin | Mutinynet faucet | Blocktank's regtest deposit |

USD₮ stays on Ethereum Sepolia. Bitkit's USD₮ runs on Arbitrum One only; to
match it, see [BITKIT-USDT-FORK.md](BITKIT-USDT-FORK.md). The wallet does
not support Lightning in any mode.

You > Network details shows the active servers and the chain mode.

### Limits for Paykit payments

Bitkit's esplora API answers 404 to `/tx/<txid>/outspend/<vout>` and
`/address/<address>/txs/chain/<txid>`. In this mode:

- A Bitcoin payment that can never confirm stays pending, and blocks the next
  one: the app cannot see that another transaction spent its coins.
- For the same reason, sending a pending payment again can replace another
  transaction of this wallet that spends the same coins.
- A proof for an address with more than one page of transactions cannot be
  checked.

## Build and run

**Debug.** Start Metro with the switch:

```sh
npm run start:bitkit-regtest
# same as: EXPO_PUBLIC_BTC_CHAIN=bitkit-regtest npx expo start --dev-client --clear
```

The native Debug build is the same in both modes. Build it as in the
[README](../README.md#run-it), then open the dev client on this Metro
server. The mode comes from the Metro process that serves the bundle.

**Release.** The bundle is made during the build, so set the switch there:

```sh
EXPO_PUBLIC_BTC_CHAIN=bitkit-regtest npx expo run:ios --configuration Release --device "<simulator>" --no-bundler
```

Do not export the variable in your shell. `npm start` would then bundle
regtest, and `npm test` would fail.

### Use a separate install per chain mode

Run each mode in its own install, on its own simulator. Do not open an
existing install on another mode's bundle: the app stores its state per
install and does not check which network it came from. This holds for both
switches, `EXPO_PUBLIC_BTC_CHAIN` and `EXPO_PUBLIC_EVM_CHAIN`.

To reuse a simulator, erase it first. Removing the app is not enough on
iOS, because Keychain items survive an uninstall.

To go back to Mutinynet, stop Metro, run `npm start`, and use a Mutinynet
install.

## The demo phrase (optional)

A regtest Debug build on iOS can restore its own demo phrase. Put it in the
git-ignored `.env.demo` as `BITKIT_REGTEST_MNEMONIC`, then write the
prefill file:

```sh
node scripts/demo-env.mjs
```

The script writes `src/config/demo.local.ts` (git-ignored, mode 600) and
never prints a phrase. A regtest build on Android gets no prefill, so one
phrase never runs on two devices. There is also no prefill when USD₮ runs
on the Arbitrum fork. Release builds never contain it.

## Fund and mine

Regtest has no faucet. Blocktank's staging API makes coins on request, and
needs HTTP basic auth. Put the credentials in `.env.demo`, never in a
tracked file:

| Key | What it is |
|---|---|
| `BLOCKTANK_REGTEST_AUTH` | `user:password` for Blocktank's staging `/regtest/*` routes |

It is a Synonym team secret; ask the Bitkit team for it. The script reads
it from the environment first, then from `.env.demo`, and never prints it.

```sh
node scripts/fund-btc.mjs --chain bitkit-regtest bitkit-regtest 100000   # the demo phrase's address
node scripts/fund-btc.mjs --chain bitkit-regtest bcrt1q… 50000           # any regtest address
node scripts/fund-btc.mjs --chain bitkit-regtest --mine 1                # mine a block
node scripts/fund-status.mjs --chain bitkit-regtest                      # the demo phrase's balance
```

The wallet's own address is on Receive and in You > Test funds. A deposit
is followed by one mined block, so it confirms at once. A payment stays
pending until somebody mines the next block.

The scripts pick the chain only from `--chain`.

**If a deposit does not finish cleanly, do not fund again straight away.**
The coins may already be sent:

| What the script says | What to do |
|---|---|
| The reply has no transaction id | The deposit was accepted and its block mined. Check the address in the explorer. |
| The deposit was sent, but mining failed | Run `--mine 1`. |
| The deposit request failed without an answer | Check the address in the explorer. If the coins are there, run `--mine 1`. |

You can also fund and mine from Bitkit: Settings › Dev Settings › Blocktank
Regtest. A Debug build reads the same credentials at launch:

```sh
SIMCTL_CHILD_BLOCKTANK_REGTEST_AUTH='user:password' xcrun simctl launch <udid> to.bitkit
```

## Pay between the two wallets

1. Build and run a **Debug** build from Bitkit's `bitkit-ios` repository,
   and create a wallet.
2. Copy the on-chain address from one app's Receive screen. It starts with
   `bcrt1`.
3. Send to it from the other app.
4. Mine a block with `--mine 1`.
