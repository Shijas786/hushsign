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

## Who sees what

| | Your IP | Wallet addresses | Payment note |
|---|---|---|---|
| Nym entry gateway | Yes | No | No |
| Hushsign service | No | Yes, in blockchain calls | No |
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

Tests: `cargo test` in `mailbox`, `npm test` in `web`.

Keys are kept in the browser. Use testnet funds only.
