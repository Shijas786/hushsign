<p align="center"><img src="web/src/art/mark.svg" alt="" width="72"></p>
<h1 align="center">Hushsign</h1>
<p align="center">A Safe approves payroll. Each payee gets a private note. The browser talks to BNB Chain through Nym.</p>
<p align="center"><a href="https://hushsign.vercel.app"><b>Open the app</b></a> · <a href="docs/ROUTING-REPORT.md">Routing report</a> · <a href="https://hushsign.vercel.app/#/verify">Verify a payment</a></p>

[![Two private USDT notes and both signatures checked through Nym](docs/media/private-usdt.webp)](https://hushsign.vercel.app/#receipt)

A team wallet needs several people to approve each payment. Those approvals usually pass through a server that sees every signer's IP address next to their wallet. In Hushsign, payment requests, signatures, pool records, withdrawals and blockchain calls travel as messages over the [Nym](https://nym.com) mixnet. [Privacy Pools v2](https://github.com/0xbow-io/privacy-pools-v2-monorepo) keeps payee addresses out of the Safe's deposit. **Amounts are public. BSC testnet only.**

## Check it yourself

| Do this | What you will see | You need |
|---|---|---|
| Choose **Start private payroll** on [Hushsign](https://hushsign.vercel.app) | A signing room with steps for setting up a Safe, funding it and preparing payroll | Test funds for the Safe, test BNB for the sender's gas |
| [Open a private USDT payroll](https://hushsign.vercel.app/#/verify/0x234a6f594e9f50f259849193ea924bbef829d2b175354d6dfc04dabab5f91864) and choose **Check on BNB Chain** | Two signatures, two deposits and a timed breakdown of your own verification through Nym | Nothing |
| Choose **Get paid** or open [Private pay](https://hushsign.vercel.app/#/pay) | One-time setup or unspent notes, balances before fees and pool approval status | Back up the browser wallet before accepting money |
| Open [Dashboard](https://hushsign.vercel.app/#/dashboard) | Reopen a room, retry an undelivered receipt, see locally saved withdrawals or back up your wallet | Unlock this browser or restore an encrypted backup |
| Open [the app](https://hushsign.vercel.app) and choose **Try a public payment** | A public Safe payment on BSC testnet, signed by you and our automated signer | No wallet to install, no BNB while sponsorship is available |
| Open [this payroll](https://hushsign.vercel.app/#/verify/0xcc80bb9087da302514772086ba5f586bb6eed654ca53a527f39b798891e92069) and choose **Check on BNB Chain** | 12 people paid in one transaction, and the two signers who approved it | Nothing |
| Open [Routing report](https://hushsign.vercel.app/#/routing), choose **Compare IPs** and **Try to skip Nym** | The same endpoint sees your browser and the relay separately. Browser policy blocks direct RPC. | Nothing |
| Read [the published routing report](docs/ROUTING-REPORT.md) | Every host contacted, both IP addresses, and speed with and without Nym | Nothing |

## How it works

1. One person opens a room and shares its private link. The link holds the room key.
2. Each signer joins. The room creates a [Safe](https://safe.global) on BSC testnet with those signers.
3. Someone writes a payment. It is encrypted in the browser and left in the mailbox through Nym.
4. The others collect it, check it and sign in the page.
5. With enough signatures, anyone in the room sends the payment to BNB Chain, also through Nym.

```mermaid
flowchart LR
  A[Signer's browser<br/>holds the keys] -- sealed messages --> N((Nym mixnet))
  B[Another signer] -- sealed messages --> N
  N --> M[Hushsign service<br/>mailbox and relay]
  M --> C[BNB Chain<br/>Safe 1.4.1]
  M --> F[MegaFuel<br/>eligible calls]
  M --> P[Pool index, approval service and relayer]
  C -->|Approved deposits| V[Privacy Pools v2]
  P -->|Approval roots and withdrawals| V
  W[Payee browser] -->|Pool reads and proof| N
```

Compare [direct and Nym timings](docs/ROUTING-REPORT.md#4-speed-with-and-without-nym) for common chain reads. Syncing pool history, proving, gateway changes and chain confirmation take longer. If Nym drops, sending stops. It never switches to a direct connection.

The browser may connect only to Nym's directory and the entry gateways in [`gateways.ts`](web/src/core/gateways.ts), each run by a different operator. If one is down, the app tries another. A private withdrawal is sent, and its receipt read, from a new Nym address. Notes are looked up in the browser from the pool's public records, so the service is never asked about one note.

## Parts

| Folder | What it does |
|---|---|
| `web` | Holds keys, encrypts, signs, finds notes and makes proofs locally. |
| `mailbox` | An always-on Nym service in Rust. Stores sealed messages and forwards a short list of BNB Chain calls. |
| `web/cosigner` | Two separate workers: the automated signer for public payments, and the pool index, approval service and withdrawal relayer. |

## Pay a whole team

**Private** is the default for a new payment in a team room. Choose BNB or USDT and one person or up to five people. Safe's `MultiSendCallOnly` makes the deposits atomic.

1. **Team:** Use **Invite signers** only for people who should see the entire payroll. Use **Copy payee link** for everyone receiving a note. It contains no room key.
2. **Payee:** Open [Get paid](https://hushsign.vercel.app/#/pay), create or unlock a wallet, and turn on Private pay once. This publishes public keys on chain. Back up the wallet and give the team only the address under **Share with payroll**.
3. **Team:** Fund the Safe, choose **New payment** and enter each address and amount. Each signer rebuilds the note commitments and checks the Safe transaction before signing. A USDT batch approves only the payroll total. The signer sending the batch pays gas unless MegaFuel covers it.
4. **Payee:** Check Private pay again after approval. The Safe has finished spending; each person now owns their own note. Choose a fresh destination, review the fee and net amount and withdraw. No further team signatures or BNB balance are needed for this withdrawal.

The relayer pays gas up front and takes **0.1% plus estimated gas** from the note, in the same asset. The gas component is a fixed budget of 1,000,000 gas units at the quoted gas price (minimum 0.1 gwei), not a reimbursement of the exact receipt cost. USDT uses a fixed testnet rate of 13 USDT per BNB. The proof binds the payout and fee. The relay accepts a quote whose gas price is between two thirds and one and a half times the current one, because the price moves while the proof is made. Outside that range, or if less than 10% would remain, it refuses the withdrawal rather than changing the payout.

**Emergency exit** bypasses approval and the relayer, returns the note publicly to the payee wallet and costs that wallet test BNB. The page still needs Nym and our pool index.

**Public** sends directly to up to 12 addresses with one set of signatures. Paste a list from a spreadsheet and sign once. MegaFuel can cover up to 12 people in BNB or 6 in USDT. If it declines, the signer sending the payment needs test BNB. **Verify** shows public recipients or private deposit amounts, never a guessed recipient.

### Testnet receipts

On the live site, the relayer sent both withdrawals below. In each case the destination balance increased by the exact amount quoted in the browser. The [routing report](docs/ROUTING-REPORT.md#5-private-payroll-over-nym) lists the hosts contacted during each withdrawal.

| Note | Fee deducted | Net received |
|---|---|---|
| 0.00012 BNB | 0.00010012 BNB | [0.00001988 BNB](https://testnet.bscscan.com/tx/0x3c66b62edc3dae08806f8b884a36f2a7271b5a1ab552993bb934a794d679afef) |
| 0.0015 USDT | 0.0013015 USDT | [0.0001985 USDT](https://testnet.bscscan.com/tx/0xe9750a54e28855469c47b79edec99c8b811c8f8eb972b29df1a9c1d6011ef378) |

Earlier end-to-end runs:

| Run | Safe deposits | Relayed withdrawal | Second payee's public exit |
|---|---|---|---|
| Browser over Nym | [BNB payroll](https://testnet.bscscan.com/tx/0x51ab6c2268fd653a2d5fc0eae9f13d6cee069d1ea0bfdcf24971402609e316d0) | [0.00015 less 0.00010015 = 0.00004985 BNB](https://testnet.bscscan.com/tx/0xc44e7d9876e940c6b3234760ad4a2e99d80ca9d78c7962ecaa4be443a6d686dd) | Not part of this run |
| Direct integration test | [USDT payroll](https://testnet.bscscan.com/tx/0x234a6f594e9f50f259849193ea924bbef829d2b175354d6dfc04dabab5f91864) | [0.003 less 0.001303 = 0.001697 USDT](https://testnet.bscscan.com/tx/0x384e790b44c3fa91e72d65c4f347afd9924645df7da9344383f38af0a4dd3f90) | [USDT exit](https://testnet.bscscan.com/tx/0xbcbd9059d955e5d76adb6e5f173ae5f27cc82d4dcd6906aab83943a528e87aa6) |
| Direct integration test | [BNB payroll](https://testnet.bscscan.com/tx/0xacff52c40f2194635969cce982b87b3af6e2222746c25130346a3d7c821b4033) | [0.0003 less 0.0001003 = 0.0001997 BNB](https://testnet.bscscan.com/tx/0xe7ddcfb7d70674559d8e6fb9162c598271cecdc44b6debed688582c02daf86be) | [BNB exit](https://testnet.bscscan.com/tx/0xe78d6c42e46a9bf3f06189f773a1c915f88eb6bb1d18796c0079613b6ab5bf2d) |

![A payroll slip signed by Ana and Ben and stamped Paid](docs/media/payroll.webp)

![The Verify page listing the 12 people paid and the two valid signatures](docs/media/verify.webp)

## Keep your key

Reading a receipt does not create a wallet. When you first sign or get paid, save a passkey and confirm it to encrypt your personal signing key and saved room links in this browser. The passkey unlocks the key, not the team Safe. Devices without WebAuthn PRF can use a password instead (PBKDF2-SHA256, 600,000 rounds). Both paths use AES-GCM. Returning users of the older version can protect the existing wallet without changing addresses. Until that step the old browser copy is still unencrypted.

**Lock wallet** or reload to end this tab’s session. While unlocked, the site can sign and read your room links. Treat room URLs and browser history as sensitive. A synced passkey alone cannot restore deleted site data. **Back up wallet** saves your key and room links to a separate password-encrypted file. **Restore a wallet** opens it locally on another device and uses the backup password to protect that browser copy. Never share the file or password with payroll.

**Alert me** tells you when a payment needs you while the room is open in a background tab. The alert never shows an amount or a name.

## Try it alone

To check a private payroll without funding a Safe, open [the payroll slip](https://hushsign.vercel.app/#receipt) and choose **Verify through Nym**. It reads the two deposits and checks the signatures against BSC testnet.

**Try a public payment** opens a room with our automated second signer. It funds a 2 of 2 Safe and approves one small payment after you sign it. You then send the payment to BSC testnet.

To do this, the page gives our signer that room's key, so our service can read that room. It never receives the key of a room you open with your team.

## What we protect

| | Your IP | Wallet addresses | Payment note |
|---|---|---|---|
| Nym entry gateway | Yes | No | No |
| Hushsign service | No | Yes, in blockchain calls | Only in rooms with our automated signer |
| BNB Chain | No | Yes | No |
| Others in the room | No | Yes | Yes |

The website host sees requests for the page and public proving files; Nym's directory and entry gateway see your IP during connection. The service can see addresses queried for setup, amounts, timing and withdrawal requests. It can link requests that share a Nym address. A withdrawal has its own, but close timing can still suggest who made it. Room members know the intended payees. The Safe, its balance, owners, signers and each deposit amount are public. Public payments show recipients too. Withdrawals show their destination, amount, relayer and time. **This testnet pool is small:** matching deposits to withdrawals by time and amount may be easy. See [What we protect](https://hushsign.vercel.app/#/protect).

## Built with BNB Chain

| Part | How it is used |
|---|---|
| BSC testnet | Holds every Safe and payment |
| [Safe 1.4.1](https://github.com/safe-global/safe-smart-account) | The team wallet, and `MultiSendCallOnly` for payroll. We wrote no contract that holds money |
| [MegaFuel](https://docs.bnbchain.org/bnb-smart-chain/developers/paymaster/overview/) | Sponsors eligible Safe creation, payments and private account setup |
| [Privacy Pools contracts](web/src/core/pool.ts) | Our deployment of 0xbow's contracts on chain 97, from block 150808086, not an official BSC deployment |

We index finalized events and approve all recognized test deposits. The browser checks the approval list against the on-chain root. This is not compliance screening. We can delay or refuse approval or relay service; the operator does not hold payees' spending keys.

## Limits

- Testnet only. Payments are in BNB or USDT (`0x337610d27c682E347C9cD60BD4b3b107C9d34dDd` on BSC testnet).
- Signing keys live in the browser. Clearing its data removes them unless you have a backup, so use testnet funds only.
- The code has not been audited. The Nym SDK in our mailbox pulls in Rust packages with known security advisories (`cargo audit` in `mailbox` lists them).
- The mailbox takes encrypted messages from anyone, because it cannot know who is asking. Limits on message size, room size and total storage protect it, but a flood could fill it and pause new approvals. It cannot sign for a team or move money from a Safe.

## Run it

```sh
(cd mailbox && cargo run --release)      # prints the mailbox address
# In another terminal, from the repo root:
cd web && npm ci
echo "VITE_MAILBOX=<that address>" > .env.local
npm run dev
```

To pay gas for signers with [MegaFuel](https://docs.bnbchain.org/bnb-smart-chain/developers/paymaster/overview/), restrict a private BSC testnet policy to Safe creation and execution, plus the keystore registration and viewing-key calls for setup. Give the mailbox `MEGAFUEL_KEY` and `MEGAFUEL_POLICY`. Without them, the browser wallet pays.

For **Try a public payment**, also run `npm run cosigner` in `web`, then start `node dist-cosigner/cosigner.mjs` (Node 22). Give it and the mailbox the same `DATA_DIR` and a funded BSC testnet key in `COSIGNER_KEY`. The included `Dockerfile` runs both.

For private payments, point `VITE_MAILBOX` at a running pool-enabled mailbox. To host your own, set your deployment addresses and block in `web/src/core/pool.ts`. In `web/src/core/relay.json`, set `contract` to your relay contract and `sender` to the **public address** of your pool worker. Rebuild the web app, mailbox and worker together: the browser, withdrawal check and transaction must use the same contract.

The `POOL_KEY` must be funded and authorized to update that registry; keep it stable because it also derives the approval reading key. Set it on the mailbox and run `node dist-cosigner/pool.mjs` after `npm run cosigner`, sharing the same absolute `DATA_DIR` (Node 22.18+). Use one worker per key and a persistent volume. The Docker image starts the configured workers.

Tests: `cargo test --release --locked` in `mailbox`, `npm test` in `web`. The [opt-in live test](web/test/private.live.test.ts) spends test funds and talks directly to an RPC and the worker database; it checks both Safe signatures, withdrawal fees, balances and emergency exit, not routing. `npm run report` measures the routes separately.

Hushsign source: [MIT](LICENSE). The combined web distribution includes [snarkjs](https://github.com/iden3/snarkjs/tree/v0.7.5) and [Privacy Pools circuit artifacts](https://github.com/0xbow-io/privacy-pools-v2-monorepo/tree/c06c4b984da848cf517ee4a3e9b933d3188c06e0/packages/circuits) under [GPLv3](web/public/pool/COPYING). The browser verifies each artifact against the SDK's pinned SHA-256 manifest.
