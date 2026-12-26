import { expect, test } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { ALLOWANCE, isOurSafe, toSign } from '../cosigner/rules';
import { buildRoom, signPayment } from '../src/core/room';
import { paymentHash, USDT, type Payment } from '../src/core/safe';

const [visitor, ours, other] = ['1', '2', '3'].map((n) => privateKeyToAccount(`0x${n.repeat(64)}`));
const wallet = '0x00000000000000000000000000000000000000aa';
const safe = { owners: [visitor.address, ours.address], threshold: 2, nonce: 0, balance: ALLOWANCE };

async function room(value: bigint, signer = visitor, to = wallet as Payment['safe'], token?: Payment['token']) {
  const payment: Payment = { safe: to, to: other.address, value: value.toString(), nonce: 0, token };
  return buildRoom([
    { by: visitor.address, at: 1, entry: { kind: 'open' } },
    { by: visitor.address, at: 2, entry: { kind: 'propose', payment, note: '' } },
    { by: signer.address, at: 3, entry: { kind: 'sign', hash: paymentHash(payment), sig: await signPayment(signer, payment) } },
  ]);
}

test('our signer approves only a small payment the visitor signed first', async () => {
  expect(toSign(await room(ALLOWANCE), wallet, safe, ours.address)).toBeDefined();
  expect(toSign(await room(ALLOWANCE + 1n), wallet, safe, ours.address)).toBeUndefined();
  expect(toSign(await room(ALLOWANCE, visitor, wallet, USDT), wallet, safe, ours.address)).toBeUndefined();
  expect(toSign(await room(ALLOWANCE, other), wallet, safe, ours.address)).toBeUndefined();
  expect(toSign(await room(ALLOWANCE, ours), wallet, safe, ours.address)).toBeUndefined();
  expect(toSign(await room(ALLOWANCE, visitor, other.address), wallet, safe, ours.address)).toBeUndefined();
});

test('our signer only helps a two-person Safe it shares with the visitor', async () => {
  const r = await room(1n);
  expect(isOurSafe(r, safe, ours.address)).toBe(true);
  expect(isOurSafe(r, { ...safe, threshold: 1 }, ours.address)).toBe(false);
  expect(isOurSafe(r, { ...safe, owners: [visitor.address, other.address] }, ours.address)).toBe(false);
  expect(isOurSafe(r, { ...safe, owners: [...safe.owners, other.address] }, ours.address)).toBe(false);
});
