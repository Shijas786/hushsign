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

## 2. Comparing browser and service egress

| | Address |
|---|---|
| This browser | `140.232.64.x` |
| Service egress, measured via ipify | `152.55.181.69` |

The service receives calls from a Nym address. This compares the site host's view of the browser to an outbound IP check from the service; it is not an RPC provider's access log.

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

## 5. Private payroll over Nym

**Live site, 2026-12-27 UTC.** Two fresh browser contexts ran the deployed Private pay code to discover approved notes, quote fees, prove ownership and submit withdrawals. Both contacted `hushsign.vercel.app` for the app and proving files, `validator.nymtech.net` for the directory, and one gateway each:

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

- WebSocket gateways are chosen by Nym, so the policy allows any `wss:` host. The list in part 1 shows which ones were used.
- The Hushsign service sees the wallet addresses inside blockchain calls, but not whose IP they came from.
- The website, public proving files, optional same-site IP lookup and Nym bootstrap are direct. File names and timing can suggest an action. Outbound links open outside Hushsign.
- Safe owners, signatures and amounts are public. Private deposits omit payees, but withdrawal addresses, amounts and times can be correlated. Emergency exit identifies the payee. This is a small testnet pool.
