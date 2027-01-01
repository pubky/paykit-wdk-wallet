# Run USD₮ on a local Arbitrum fork

This guide runs the wallet's USD₮ on a private copy of Arbitrum One on your
Mac. Bitkit's USD₮ runs on Arbitrum One only, so a Bitkit iOS Debug build
pointed at the same copy can share it, without real money.

> **Not run yet.** Nothing in this guide has been run against a live fork.
> Unit tests cover the wallet's side only. The biggest open question is
> whether Bitkit can *send* USD₮ on the fork (see "Start the bundler and
> paymaster").

> **Addresses only for now.** Paying Bitkit by pubky, and payment proofs,
> return with Paykit 0.2 ([PLAN.md](PLAN.md)).

## What changes in this mode

The switch is `EXPO_PUBLIC_EVM_CHAIN=arbitrum-fork`
([`src/config/evmChain.ts`](../src/config/evmChain.ts)). Leave it unset for
Sepolia. Any other value stops the app at launch.

| | Default (Sepolia) | `arbitrum-fork` |
|---|---|---|
| Chain id | `11155111` | `42161` |
| RPC | `https://rpc.sepolia.ethpandaops.io` | `http://127.0.0.1:18545` (Anvil) |
| USD₮ token | Aave test USDT `0xaA8E…33D0` | USD₮0 `0xfd08…cbb9` |
| Explorer links | Sepolia Etherscan | none |
| Activity history | Blockscout Sepolia | none |
| Test funds | Aave faucet and a public ETH faucet | `scripts/fund-fork.mjs` |

In this mode the wallet also:

- reads payment codes for the fork,
  `ethereum:<USD₮0>@42161/transfer?address=…`;
- hides the Aave faucet and refuses every contract call, because what lives
  at the faucet's address on Arbitrum is unknown;
- uses its own WDK asset ids, so fork balances do not share a cache entry
  with Sepolia's.

Bitcoin is a separate switch ([BITKIT-DEMO.md](BITKIT-DEMO.md)).

There is no mode for Arbitrum One with real funds, on purpose. Key
protection here is demo-grade, and payment codes without a chain id are
read as the build's own chain, which is safe only on test networks.

## What you need

- The wallet's Debug build ([README](../README.md#run-it)).
- [Foundry](https://getfoundry.sh/), for `anvil` and `cast`.
- For Bitkit: an iOS Debug build, and a checkout of Bitkit's `bitkit-core`
  repository for its `tests/usdt-fork` fixture.

Keep these local ports free:

| Port | Service | Who talks to it |
|---|---|---|
| `18545` | Anvil, the fork | the wallet, the fixture, the shim, `fund-fork.mjs` |
| `18546` | bitkit-core's bundler and paymaster fixture | Bitkit |
| `18547` | this repository's `receiptLogIndex` shim | Bitkit |

The wallet alone needs only steps 1, 5 and 6. Run each service in its own
terminal, and keep it running for the whole demo.

## 1. Start the fork

```sh
anvil --fork-url https://arb1.arbitrum.io/rpc --host 127.0.0.1 --port 18545 --no-cors
```

`--no-cors` matters. Without it, any web page open on the Mac could call
the fork's `anvil_*` methods and rewrite balances.

Anvil forks the latest block. For runs you can repeat, add
`--fork-block-number <block>`. The public RPC behind the fork is rate
limited, so the first calls can be slow or fail.

Anvil keeps the fork in memory. When you stop it, every balance and payment
on it is gone. Start the fixture and the shim again after Anvil, and fund
again. If the app paid with Paykit on the old fork, install it again too: it
counts the nonces of those payments, so the next one would never run.

## 2. Start the bundler and paymaster

Skip this step unless you want Bitkit to send USD₮. Bitkit sends it through
a bundler and pays the fee in USD₮0 through a paymaster. bitkit-core ships a
stand-in for both:

```sh
cd <bitkit-core>/tests/usdt-fork
npm ci && npm start
```

**Unproven:** the fixture was written for one fixed test account. Whether
Bitkit can send from its own address through it has not been checked.
Receiving needs none of this: the wallet sends a plain token transfer.

## 3. Start the `receiptLogIndex` shim

```sh
node scripts/arbitrum-fork-rpc.mjs
# same as: node scripts/arbitrum-fork-rpc.mjs --port 18547 --upstream http://127.0.0.1:18545
```

Bitkit's payment proofs name a token transfer by its position in the
receipt. Bitkit reads that position from a `receiptLogIndex` field, which
its own RPC gateway adds and plain Anvil does not. The shim is a proxy that
adds the field to every receipt and passes everything else through.

Plain payments do not need the field. The shim matters once payment proofs
return, and using it now keeps Bitkit's setup the same.

It listens on `127.0.0.1` only, forwards only to `127.0.0.1`, and refuses
requests from a browser. The wallet does not use it.

## 4. Launch Bitkit on the fork

A Bitkit Debug build reads its USD₮ servers from the launch environment:

```sh
xcrun simctl terminate <udid> to.bitkit
SIMCTL_CHILD_USDT_RPC_URL=http://127.0.0.1:18547 \
SIMCTL_CHILD_USDT_BUNDLER_URL=http://127.0.0.1:18546 \
SIMCTL_CHILD_USDT_DEPOSITS_URL=http://127.0.0.1:1 \
SIMCTL_CHILD_USDT_BRIDGES_URL=http://127.0.0.1:1 \
  xcrun simctl launch <udid> to.bitkit
```

- **Always start Bitkit with this command.** Opened from its icon, it uses
  the servers in its build, not the fork.
- Deposits and bridges point at a port where nothing listens. An empty
  value would fall back to the servers in the build.
- To fund Bitcoin from Bitkit too, add the credentials line from
  [BITKIT-DEMO.md](BITKIT-DEMO.md#fund-and-mine).

In Bitkit, tap **Enable USDT** when it offers USD₮, then copy its USD₮
address from the receive screen.

## 5. Build and run the wallet

```sh
npm run start:arbitrum-fork   # USD₮ on the fork, Bitcoin on Mutinynet
npm run start:bitkit-demo     # USD₮ on the fork, Bitcoin on Bitkit's regtest
```

Then open the dev client on this Metro server. Release builds and exported
variables work as in
[BITKIT-DEMO.md](BITKIT-DEMO.md#build-and-run).

Use a separate install for this mode
([why](BITKIT-DEMO.md#use-a-separate-install-per-chain-mode)). The demo
prefill is off here, so create a new wallet.

On the iOS simulator, `127.0.0.1` is your Mac. On an Android emulator,
forward the port:

```sh
adb reverse tcp:18545 tcp:18545
```

You > Network details shows the fork's RPC, chain id 42161 and the chain
mode.

### Plain HTTP to the fork

The wallet reaches the fork only through WDK's worklet, which opens its own
sockets. It is not checked whether iOS's and Android's rules on plain HTTP
apply to those sockets. The projects that `npx expo prebuild` generates on
SDK 56 set these rules:

| Build | Plain HTTP to `127.0.0.1` |
|---|---|
| iOS, Debug and Release | Allowed (`NSAllowsLocalNetworking`) |
| Android Debug | Allowed (`usesCleartextTraffic`) |
| Android Release | Not enabled |

If an Android Release build cannot reach the fork, set
`"usesCleartextTraffic": true` under `android` in the
`expo-build-properties` options in `app.json`, and build again. That allows
plain HTTP to every host, so do not commit it.

## 6. Fund the wallets

```sh
node scripts/fund-fork.mjs <wallet 0x address> <Bitkit 0x address>   # 1,000 USD₮0 and 1 ETH each
node scripts/fund-fork.mjs 0xAbc… --usdt 250 --eth 0.5
```

The wallet's address is on You > Test funds.

- The script **sets** balances. Each address ends with exactly the amounts
  given, whatever it held before.
- It refuses an `--rpc` that is not `http://127.0.0.1`, and a node that is
  not Anvil on chain 42161.
- It reads no `.env.demo` and no secret.
- It warns when the fork's clock is more than 5 minutes from your Mac's.
  `--sync-time` moves a fork that is behind to the current time. A fork
  cannot go back: if it is ahead, restart Anvil. Plain payments do not
  depend on the clock, but payment proofs will.

Then send to an address from either app. Anvil mines each transaction as it
arrives.

## Known gaps

- **Received payments never show in Activity.** The fork has no history
  API, so only the balance moves.
- **Sent payments show only until a restart.** The record is in memory and
  keeps the latest 50 sends, Bitcoin and EVM together.
- **Anvil forgets everything when it stops.**
- **Nothing enforces a separate install per mode.**

## Not tested

- The scripts against a live Anvil.
- The wallet's worklet reaching `http://127.0.0.1:18545`, on either
  platform.
- Any payment on the fork, in either direction.
- Bitkit sending USD₮ through bitkit-core's fixture.
