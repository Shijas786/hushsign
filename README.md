<p align="center"><img src="web/src/art/mark.svg" alt="" width="72"></p>
<h1 align="center">Hushsign</h1>
<p align="center">Approve team payments on BNB Chain without showing anyone where the signers are.</p>
<p align="center"><a href="https://hushsign.vercel.app"><b>Open the app</b></a> · <a href="docs/ROUTING-REPORT.md">Routing report</a> · <a href="https://hushsign.vercel.app/#/verify">Verify a payment</a></p>

[![Hushsign home page: a sealed payment slip and a pen](docs/media/home.webp)](https://hushsign.vercel.app)

A team wallet needs several people to approve each payment. Those approvals usually pass through a server that sees every signer's IP address next to their wallet. In Hushsign, payment requests, signatures and blockchain calls travel as messages over the [Nym](https://nym.com) mixnet.

## Check it yourself

| Do this | What you will see | You need |
|---|---|---|
| Open [the app](https://hushsign.vercel.app) and choose **Try it now** | A real Safe payment on BSC testnet, signed by you and our automated signer, in about a minute | No wallet, no BNB |
| Open [this payroll](https://hushsign.vercel.app/#/verify/0xcc80bb9087da302514772086ba5f586bb6eed654ca53a527f39b798891e92069) and choose **Check on BNB Chain** | 12 people paid in one transaction, and the two signers who approved it | Nothing |
| Open [Routing report](https://hushsign.vercel.app/#/routing) and choose **Try to skip Nym** | Your own browser blocking the direct call | Nothing |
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
  M --> F[MegaFuel<br/>pays the gas]
```

Calls take about 1.2 seconds through Nym and 0.1 directly ([measurements](docs/ROUTING-REPORT.md#4-speed-with-and-without-nym)). If Nym drops, sending stops. It never switches to a direct connection.

## Parts

| Folder | What it does |
|---|---|
| `web` | The app. Holds the keys, encrypts, signs, and talks only to Nym. |
| `mailbox` | An always-on Nym service in Rust. Stores sealed messages and forwards a short list of BNB Chain calls. |
| `web/cosigner` | The automated second signer behind "Try it now". Runs beside the mailbox. |

## Pay a whole team

A payroll slip pays up to 12 people in BNB or USDT with one set of signatures. Paste a list from a spreadsheet, check the names and amounts, and sign once. It uses Safe's own `MultiSendCallOnly` contract, so either everyone is paid or no one is. **Verify** reads the list back from BNB Chain.

Free gas covers 12 people in BNB or 6 in USDT. For a longer USDT list, the signer who sends it may need a little test BNB.

![A payroll slip signed by Ana and Ben and stamped Paid](docs/media/payroll.webp)

![The Verify page listing the 12 people paid and the two valid signatures](docs/media/verify.webp)

## Keep your key

The signing key lives in your browser. **Back up wallet** saves it and your room links to a file locked with your password (PBKDF2 and AES-GCM). **Restore a wallet** on the home page brings them back on any device. The file is made and opened in the browser.

**Alert me** tells you when a payment needs you while the room is open in a background tab. The alert never shows an amount or a name.

## Try it alone

**Try it now** opens a room with our automated second signer. It funds a 2 of 2 Safe and approves one small payment after you sign it. You then send the payment to BSC testnet.

To do this, the page gives our signer that room's key, so our service can read that room. It never receives the key of a room you open with your team.

## What we protect

| | Your IP | Wallet addresses | Payment note |
|---|---|---|---|
| Nym entry gateway | Yes | No | No |
| Hushsign service | No | Yes, in blockchain calls | Only in **Try it now** rooms |
| BNB Chain | No | Yes | No |
| Others in the room | No | Yes | Yes |

The website's host and Nym's network directory see your IP when the page loads and connects. Payments are public on BNB Chain: the Safe, the amounts, the recipients and the wallets that approved them. The app's [What we protect](https://hushsign.vercel.app/#/protect) page lists the limits too.

## Built with BNB Chain

| Part | How it is used |
|---|---|
| BSC testnet | Holds every Safe and payment |
| [Safe 1.4.1](https://github.com/safe-global/safe-smart-account) | The team wallet, and `MultiSendCallOnly` for payroll. We wrote no contract that holds money |
| [MegaFuel](https://docs.bnbchain.org/bnb-smart-chain/developers/paymaster/overview/) | Pays the gas, so a signer's wallet can stay empty |

## Limits

- Testnet only. Payments are in BNB or USDT (`0x337610d27c682E347C9cD60BD4b3b107C9d34dDd` on BSC testnet).
- Signing keys live in the browser. Clearing its data removes them unless you have a backup, so use testnet funds only.
- The code has not been audited.

## Run it

```sh
cd mailbox && cargo run --release        # prints the mailbox address
cd web && npm install
echo "VITE_MAILBOX=<that address>" > .env.local
npm run dev
```

To pay gas for signers with [MegaFuel](https://docs.bnbchain.org/bnb-smart-chain/developers/paymaster/overview/), create a private policy on BSC testnet that allows only `createProxyWithNonce` and `execTransaction`, then give the mailbox `MEGAFUEL_KEY` and `MEGAFUEL_POLICY`. Without them, the browser wallet pays.

For **Try it now**, also run `npm run cosigner` in `web`, then start `node dist-cosigner/cosigner.mjs` (Node 22). Give it and the mailbox the same `DATA_DIR` and a funded BSC testnet key in `COSIGNER_KEY`. The included `Dockerfile` runs both.

Tests: `cargo test` in `mailbox`, `npm test` in `web`. They run two signers from an empty room to a paid payroll, and check that nothing goes direct when Nym fails and that the signer pays when free gas fails. `npm run report` in `web` measures the routes again.

[MIT license](LICENSE)
