# Hushsign

Approve team payments on BNB Chain without showing anyone where the signers are.

A team wallet needs several people to approve each payment. Those approvals usually pass through a server that sees every signer's IP address next to their wallet. In Hushsign, payment requests, signatures and blockchain calls travel as messages over the [Nym](https://nym.com) mixnet.

## How it works

1. One person opens a room and shares its private link. The link holds the room key.
2. Each signer joins. The room creates a [Safe](https://safe.global) on BSC testnet with those signers.
3. Someone writes a payment. It is encrypted in the browser and left in the mailbox through Nym.
4. The others collect it, check it and sign in the page.
5. With enough signatures, anyone in the room sends the payment to BNB Chain, also through Nym.

## Parts

| Folder | What it does |
|---|---|
| `web` | The app. Holds the keys, encrypts, signs, and talks only to Nym. |
| `mailbox` | An always-on Nym service in Rust. Stores sealed messages and forwards a short list of BNB Chain calls. |
| `web/cosigner` | The automated second signer behind "Try it now". Runs beside the mailbox. |

## Pay a whole team

A payroll slip pays up to 12 people with one set of signatures. Paste a list from a spreadsheet, check the names and amounts, and sign once. It uses Safe's own `MultiSendCallOnly` contract, so either everyone is paid or no one is. **Verify** reads the list back from BNB Chain.

## Try it alone

**Try it now** opens a room with our automated second signer. It funds a 2 of 2 Safe and approves one small payment after you sign it. You then send the payment to BSC testnet.

To do this, the page gives our signer that room's key, so our service can read that room. It never receives the key of a room you open with your team.

## Who sees what

| | Your IP | Wallet addresses | Payment note |
|---|---|---|---|
| Nym entry gateway | Yes | No | No |
| Hushsign service | No | Yes, in blockchain calls | Only in **Try it now** rooms |
| BNB Chain | No | Yes | No |
| Others in the room | No | Yes | Yes |

The website's host and Nym's network directory see your IP when the page loads and connects. Nym does not hide which wallets approved a payment: that is public on BNB Chain.

## Run it

```sh
cd mailbox && cargo run --release        # prints the mailbox address
cd web && npm install
echo "VITE_MAILBOX=<that address>" > .env.local
npm run dev
```

To pay gas for signers with [MegaFuel](https://docs.bnbchain.org/bnb-smart-chain/developers/paymaster/overview/), create a private policy on BSC testnet that allows only `createProxyWithNonce` and `execTransaction`, then give the mailbox `MEGAFUEL_KEY` and `MEGAFUEL_POLICY`. Without them, the browser wallet pays.

For **Try it now**, also run `npm run cosigner` in `web`, then start `node dist-cosigner/cosigner.mjs` (Node 22). Give it and the mailbox the same `DATA_DIR` and a funded BSC testnet key in `COSIGNER_KEY`. The included `Dockerfile` runs both.

Tests: `cargo test` in `mailbox`, `npm test` in `web`.

Keys are kept in the browser. Use testnet funds only.
