# Routing report

Written by `npm run report` on 2026-12-28. Raw data: [routing-report.json](routing-report.json).

## 1. Every connection the browser opened

One visit to [verify a USDT payroll](https://hushsign.vercel.app/#/verify/0x234a6f594e9f50f259849193ea924bbef829d2b175354d6dfc04dabab5f91864) and compare IPs. Two signatures, two deposits. Receipt check: Payment and receipt: 4.75 s; Safe contract: 1.12 s; Owners and threshold: 1.01 s. The original payment used a direct integration test. These timings measure verification through Nym. For payments and withdrawals sent through Nym, see section 5.

| Host | Requests | Why |
|---|---|---|
| `hushsign.vercel.app` | 12 | Loads the page, and tells you your own IP when you ask |
| `validator.nymtech.net` | 5 | Nym’s public directory of gateways |
| `gateway26.petroff-staking.space:9001` | 2 | WebSocket used during Nym verification |

These hosts see your IP. The table counts requests and WebSocket openings observed by Playwright before the bypass test, not packets. The [browser transport](../web/src/core/net.ts) and [relay](../mailbox/src/relay.rs) handle these flows:

| Flow | Route | Reason |
|---|---|---|
| Room reads, encrypted messages, signer invitations | Nym | The mailbox has no browser HTTP endpoint. The optional automated signer receives its room key. |
| Safe, balances, receipts, registration, transaction submission, sponsorship | Nym | RPC batches and signed transactions go to the mailbox. |
| Pool history, approvals, withdrawal proofs and status | Nym | Common index pages are filtered locally; the relay submits withdrawals. |
| Website, scripts, fonts and proving files | Direct to site | Public assets bootstrap the app and prover. File timing can reveal activity. |
| Directory and gateway connection | Direct to Nym | Required to join the mixnet. Gateway sockets carry encrypted traffic. |
| IP comparison and bypass test | Explicit checks only | One direct IP lookup and one via Nym. The empty direct RPC probe should be blocked. |
| Explorer, faucet and source links | Direct on navigation | External websites, not background requests. |
| Service to BSC nodes, MegaFuel and IP echo | Direct from service | These see service egress. The service can link one visit's queries by Nym return address. Each withdrawal is sent from a new address. |

## 2. Comparing browser and service egress

| | Address |
|---|---|
| Browser → echo | `140.232.64.x` |
| Browser → Nym → service → echo | `152.55.181.x` |

The [same endpoint](https://hushsign.vercel.app/api/ip) saw **different addresses** before redaction. This compares egress, not an RPC provider's access log. Repeat with **Compare IPs** in [Routing report](https://hushsign.vercel.app/#/routing).

## 3. Trying to skip Nym

The page tried to call a BNB Chain node directly. Result: **Browser blocked the direct request to bsc-testnet-rpc.publicnode.com.** The site's [connection policy](../web/vercel.json) allows the site, local blob and data URLs, Nym's directory and 6 [listed gateways](../web/src/core/gateways.ts), each with a different operator. The browser also blocked a WebSocket to `nym-gateway-01.swisscryptonodes.ch:9001`, a Nym gateway that is not on the list. If a gateway does not answer, the app tries the next one.

**Failed connection:** In a separate browser context we blocked only the Nym directory (2 intercepted requests) and checked the same payroll. The app showed an error instead of a receipt. No other external host or blocked `connect-src` attempt appeared. This checks startup failure, not every possible interruption. The [transport tests](../web/test/net.test.ts) also exercise dropped replies and retries.

## 4. Speed with and without Nym

10 rounds after Nym connection, alternating which route runs first. The [local benchmark](../web/report/page.ts) sends the same read-only calls both ways, rejecting RPC errors and missing results. Only this separate benchmark contacts PublicNode directly; the service can use another provider. Times include retries. Run `npm run report` in `web` with Chrome and a configured mailbox.

| What | Nym, median | Nym, slowest | Direct, median | Direct, slowest |
|---|---|---|---|---|
| Read a Safe | 1.17 s | 1.29 s | 0.11 s | 0.22 s |
| Look up a payment | 1.75 s | 3.17 s | 0.20 s | 0.22 s |
| Identify a Safe | 1.04 s | 1.62 s | 0.11 s | 0.13 s |
| Check USDT balance | 1.04 s | 1.31 s | 0.11 s | 0.12 s |
| Read the gas price | 1.12 s | 1.64 s | 0.11 s | 0.11 s |
| Prepare a transaction | 1.06 s | 3.03 s | 0.11 s | 0.18 s |
| Leave a sealed message | 1.22 s | 1.44 s | – | – |

The benchmark uses a separate Safe for balance and contract queries. Message writes use random 400-byte payloads in one fresh room. The mailbox has no direct route to compare.

## 5. Private payroll over Nym

**Live site, 2026-12-28 UTC, with pinned gateways.** Two signers in separate browser sessions approved four payrolls from one 2 of 2 Safe: public [BNB](https://testnet.bscscan.com/tx/0x4b2b787d49e936eb104dce978563805364d20d1b73d35992769e5ab27a088e12) and [USDT](https://testnet.bscscan.com/tx/0xbca8723ad92d1b506acfee15d4878ac69c8e296dc369506334f26671973c9f22), then private [BNB](https://testnet.bscscan.com/tx/0x89485fd1436c7e153ea146f4593706e9019cacb018551c0a5843fde43498b2ea) and [USDT](https://testnet.bscscan.com/tx/0x188caedfb88d593d3531c1ef7bae0a1db7cbad7d158a0248dddc55c7bc90babf). Neither payee's address appears in the event logs of the two private payrolls. The payees then took money out:

| Action | Received | Result |
|---|---|---|
| [Private BNB withdrawal](https://testnet.bscscan.com/tx/0x6f8a5d6048b5faf4e4de05cb4ab20ee6124a58d3585f80a0f54519706d8138df) | 0.00004985 BNB | Matches the quote. The payee's and Safe's addresses are not in the transaction |
| Same note again from a second tab | Nothing | Refused in the browser before anything was sent |
| [Private USDT withdrawal](https://testnet.bscscan.com/tx/0x66384952002c47d47e5edae9e6d0af7c0f49b6cdf8803eb077f52d9c64469211) | 0.001697 USDT | Matches the quote |
| [Emergency exit](https://testnet.bscscan.com/tx/0x88b68dfb8d720ac41baf2b6beabf494b40126b36d1a70b0459943935ec3fff09) | 0.00012 BNB | Public by design |

During the USDT withdrawal and the exit, the browsers contacted only `hushsign.vercel.app`, `validator.nymtech.net` and two listed gateways: `gateway26.petroff-staking.space:9001` and `ch1.oceanus-nym-vpn-exit.ch:9001`.

**Live site, 2026-12-27 UTC, before gateways were pinned.** Two fresh browser contexts ran the deployed Private pay code to discover approved notes, quote fees, prove ownership and submit withdrawals. Both contacted `hushsign.vercel.app` for the app and proving files, `validator.nymtech.net` for the directory, and one gateway each:

| Withdrawal | WebSocket gateway | Destination balance increase |
|---|---|---|
| [BNB](https://testnet.bscscan.com/tx/0x3c66b62edc3dae08806f8b884a36f2a7271b5a1ab552993bb934a794d679afef) | `au1.oceanus-nym-vpn-exit.ch:9001` | 0.00001988 BNB |
| [USDT](https://testnet.bscscan.com/tx/0xe9750a54e28855469c47b79edec99c8b811c8f8eb972b29df1a9c1d6011ef378) | `fr1.oceanus-nym-vpn-exit.ch:9001` | 0.0001985 USDT |

No direct RPC or relay host appeared in the browser traces. A separate process checked destination balances against BSC testnet. The USDT receipt shows the split: 0.0015 USDT into the relay, 0.0013015 USDT to the relayer and the rest to the destination. The deliberately small notes make the fixed gas budget a large part of each fee.

**Local browser run against BSC testnet.**

In a separate browser run against a local build and the real mixnet, two signers [paid two BNB notes](https://testnet.bscscan.com/tx/0x51ab6c2268fd653a2d5fc0eae9f13d6cee069d1ea0bfdcf24971402609e316d0). A payee [withdrew](https://testnet.bscscan.com/tx/0xc44e7d9876e940c6b3234760ad4a2e99d80ca9d78c7962ecaa4be443a6d686dd) 0.00004985 BNB after a 0.00010015 BNB fee. The run took 340 seconds including setup, signing, proving and confirmation, not one round trip. Gateway selection, retries, history size and device speed vary.

The browser recorded `localhost:4199`, `validator.nymtech.net` and WebSocket gateways on port 9001: `exit-node.finland-5.nym.cat`, `gw-hu-02.nym.aethergate.org`, `nym-exit.ro-3.lunardao.net`, `silentrelay18.testnet25.capetown` and `node-20.privacymeow.fyi`. No BSC RPC, external approval API or withdrawal server appeared. Transaction receipts establish settlement, not routing.

To inspect a new run, open **Private pay**, check for notes, then open **Routing report** in the same tab. **Read the private pool** fetches common pages of finalized events, approval leaves and a public key over Nym. The browser filters locally and compares the reconstructed root to the registry over Nym. **Send a private withdrawal** carries the proof and polls the same job through Nym. The service, not the browser, talks directly to RPC nodes and MegaFuel. There is no direct retry path.

## Limits

- The gateway list is fixed when the site is built. If all six are down, Hushsign stops until the list is updated. A gateway sees your IP, but not what you send.
- The Hushsign service sees the wallet addresses inside blockchain calls, but not whose IP they came from.
- The website, public proving files, optional same-site IP lookup and Nym bootstrap are direct. File names and timing can suggest an action. Outbound links open outside Hushsign.
- Safe owners, signatures and amounts are public. Private deposits omit payees, but withdrawal addresses, amounts and times can be correlated. Emergency exit identifies the payee. This is a small testnet pool.
