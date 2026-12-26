# Routing report

Written by `npm run report` on 2026-12-26. Raw data: [routing-report.json](routing-report.json).

## 1. Every connection the browser opened

One visit to [the live site](https://hushsign.vercel.app) that verified a payment and compared IP addresses.

| Host | Requests | Why |
|---|---|---|
| `hushsign.vercel.app` | 12 | Loads the page, and tells you your own IP when you ask |
| `validator.nymtech.net` | 5 | Nym’s public directory of gateways |
| `nym-exit.nl-12.silentriver.foo:9001` | 2 | Nym entry gateway. Carries encrypted packets |

These three kinds of host see your IP. No BNB Chain node is in the list: those calls travel inside the Nym packets to the Hushsign service, which passes them on.

## 2. Which IP address BNB Chain sees

| | Address |
|---|---|
| This browser | `140.232.64.x` |
| Seen by BNB Chain nodes | `152.55.181.69` (the Hushsign service) |

The service receives calls from a Nym address, so it does not learn the browser's IP.

## 3. Trying to skip Nym

The page tried to call a BNB Chain node directly. Result: **Browser blocked the direct request to bsc-testnet-rpc.publicnode.com.** The site's Content Security Policy allows only the page itself, Nym's directory and WebSocket gateways.

## 4. Speed with and without Nym

10 rounds from one browser, taking turns. Both routes made the same calls. The direct route used one public node, which the service also tries first.

| What | Nym, median | Nym, slowest | Direct, median | Direct, slowest |
|---|---|---|---|---|
| Read a Safe | 1.24 s | 1.55 s | 0.11 s | 0.24 s |
| Look up a payment | 1.33 s | 2.00 s | 0.11 s | 0.13 s |
| Prepare a transaction | 1.14 s | 1.99 s | 0.12 s | 0.15 s |
| Leave a sealed message | 1.18 s | 1.45 s | – | – |

A sealed message has no direct route to compare: the mailbox can only be reached through Nym.

## Limits

- WebSocket gateways are chosen by Nym, so the policy allows any `wss:` host. The list in part 1 shows which ones were used.
- The Hushsign service sees the wallet addresses inside blockchain calls, but not whose IP they came from.
- Nym does not hide what is public on BNB Chain: the Safe, its signers, the amounts and the people paid.
