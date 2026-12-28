// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { parseEther } from 'viem';
import { Home } from '../src/Home';
import { Dashboard } from '../src/Dashboard';
import { NewPayment } from '../src/NewPayment';
import { PrivatePay } from '../src/PrivatePay';
import type { RoomModel } from '../src/RoomPage';
import { lockWallet, protectWallet, savedRooms, saveRoom, unlocked, withdrawals } from '../src/core/local';
import { newSecret } from '../src/core/seal';
import { WalletGate } from '../src/WalletGate';
import { USDT } from '../src/core/safe';
import { exit, isSetUp, received, setUp, withdraw } from '../src/core/private';
import { verifyPayment } from '../src/core/verify';

vi.mock('../src/core/verify', () => ({ verifyPayment: vi.fn() }));
vi.mock('../src/core/private', () => ({
  warm: vi.fn(), isSetUp: vi.fn(), setUp: vi.fn(), received: vi.fn(), withdrawalFee: async () => 1n,
  exit: vi.fn(), withdraw: vi.fn(),
}));

let root: Root;
let page: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  lockWallet();
  localStorage.clear();
  page = document.createElement('div');
  root = createRoot(page);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const click = (selector: string) => act(async () => { page.querySelector<HTMLButtonElement>(selector)!.click(); });

test('requires confirmation of each exit and lists only confirmed links in the dashboard', async () => {
  await protectWallet('test password');
  const secret = newSecret();
  await saveRoom({secret, name:'Payroll', opened:true});
  const tx = `0x${'af'.repeat(32)}` as const;
  vi.mocked(isSetUp).mockResolvedValue(true);
  vi.mocked(received).mockResolvedValue([{label:'0x01', commitment:'0x01', value:parseEther('1'), approved:true}]);
  vi.mocked(withdraw).mockResolvedValue(tx);
  await act(async () => root.render(createElement(PrivatePay)));
  await click('[data-note] details button');
  expect(page.querySelector('dialog')?.textContent).toContain('publicly links');
  await click('dialog .icon');
  expect(exit).not.toHaveBeenCalled();
  const input = page.querySelector<HTMLInputElement>('.to')!;
  const destination = `0x${'12'.repeat(20)}`;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, destination);
    input.dispatchEvent(new Event('input', {bubbles:true}));
  });
  await click('[data-note] .action button');
  expect(page.querySelector('dialog')?.textContent).toContain(destination);
  expect(page.querySelector('dialog')?.textContent).toContain('0.999999999999999999');
  expect(withdraw).not.toHaveBeenCalled();
  expect(withdrawals()).toHaveLength(0);
  await act(async () => {
    page.querySelector<HTMLButtonElement>('#withdraw')!.click();
    await vi.waitFor(() => expect(withdrawals()).toHaveLength(1));
  });
  expect(withdraw).toHaveBeenCalledOnce();
  expect(page.querySelector('[data-note]')).toBeNull();
  const lock = vi.fn();
  await act(async () => root.render(createElement(Dashboard, {activity:false, lock})));
  expect(page.querySelector(`a[href="#/room/${secret}"]`)?.textContent).toContain('Payroll');
  await act(async () => root.render(createElement(Dashboard, {activity:true, lock})));
  expect(page.querySelector(`a[href$="${tx}"]`)?.textContent).toContain('Private withdrawal');
  expect(page.textContent).not.toContain(destination);
});

test('separates a new team room, the payee link and the automated signer', async () => {
  await protectWallet('test password');
  await act(async () => root.render(createElement(Home)));
  expect(page.querySelector('.starts a')?.getAttribute('href')).toBe('#/pay');
  await click('#new-room');
  await vi.waitFor(() => expect(savedRooms()).toHaveLength(1));
  expect(savedRooms()[0]).toMatchObject({ opened: true, trial: false });
  expect(location.hash).toBe(`#/room/${savedRooms()[0].secret}`);
  await click('#try');
  await vi.waitFor(() => expect(savedRooms()[0].trial).toBe(true));
});

test('requires a wallet before creating a room and offers password setup without WebAuthn', async () => {
  await act(async () => root.render(createElement(Home)));
  await click('#new-room');
  expect(location.hash).toBe('#/start');
  expect(localStorage.length).toBe(0);
  const done = vi.fn();
  await act(async () => root.render(createElement(WalletGate, {payee: true, done})));
  expect(page.textContent).toContain('Create your wallet');
  expect(page.querySelector('#pay-me')).toBeNull();
  const type = (id: string, value: string) => act(() => {
    const input = page.querySelector<HTMLInputElement>(id)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  type('#wallet-password', 'test password');
  type('#wallet-repeat', 'oops');
  await click('#open-wallet');
  expect(page.textContent).toContain('do not match');
  expect(unlocked()).toBe(false);
  type('#wallet-repeat', 'test password');
  await act(async () => {
    page.querySelector<HTMLButtonElement>('#open-wallet')!.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });
  expect(unlocked()).toBe(true);
});

test('does not stamp a payroll when verification is unavailable', async () => {
  vi.mocked(verifyPayment).mockRejectedValueOnce(new Error('Nym did not connect'));
  await act(async () => root.render(createElement(Home)));
  await click('#check-payroll');
  expect(page.querySelector('[role=alert]')?.textContent).toContain('Nym');
  expect(page.querySelector('.stamp')).toBeNull();
  expect(savedRooms()).toHaveLength(0);
  expect(localStorage.length).toBe(0);
});

test('defaults to private payroll and a funded currency but keeps single and public payments', async () => {
  const r = { safe: { balance: 0n, usdt: parseEther('2') } } as RoomModel;
  await act(async () => root.render(createElement(NewPayment, { r, done: vi.fn() })));
  for (const id of ['payroll', 'private', 'usdt']) expect(page.querySelector(`#${id}`)?.getAttribute('aria-pressed')).toBe('true');
  expect(page.querySelectorAll('fieldset')).toHaveLength(2);
  await click('.tabs button:first-child');
  await click('#public');
  expect(page.querySelector('#to')).toBeTruthy();
  expect(page.querySelector('#public')?.getAttribute('aria-pressed')).toBe('true');
});

test('checks registration after setup and retries a failed pool read without registering again', async () => {
  await protectWallet('test password');
  vi.mocked(isSetUp).mockResolvedValueOnce(false).mockResolvedValue(true);
  vi.mocked(received).mockRejectedValueOnce(new Error('Pool unavailable')).mockResolvedValue([]);
  await act(async () => root.render(createElement(PrivatePay)));
  await vi.waitFor(() => expect(page.querySelector('#turn-on')).toBeTruthy());
  expect(page.querySelector('#pay-me')).toBeNull();
  await click('#turn-on');
  expect(page.querySelector('[role=alert]')?.textContent).toContain('Pool unavailable');
  await click('#check-pay');
  expect(page.querySelector('#no-notes')).toBeTruthy();
  expect(setUp).toHaveBeenCalledTimes(1);
});

test('keeps a typed destination when refreshing the same unspent note', async () => {
  await protectWallet('test password');
  vi.mocked(isSetUp).mockResolvedValue(true);
  const note = { label: '0x01', commitment: '0x01', value: parseEther('0.01'), approved: true } as const;
  vi.mocked(received).mockResolvedValueOnce([note]).mockResolvedValue([{ ...note }]);
  await act(async () => root.render(createElement(PrivatePay)));
  await vi.waitFor(() => expect(page.querySelector('.to')).toBeTruthy());
  const input = page.querySelector<HTMLInputElement>('.to')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0xabcd');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('#check-pay');
  expect(received).toHaveBeenCalledTimes(2);
  expect(page.querySelector<HTMLInputElement>('.to')?.value).toBe('0xabcd');
});

test('shares a registered address only and totals unspent notes separately by asset', async () => {
  await protectWallet('test password');
  vi.mocked(isSetUp).mockRejectedValueOnce(new Error('Nym did not connect')).mockResolvedValue(true);
  vi.mocked(received).mockResolvedValue([
    { label: '0x01', commitment: '0x01', value: parseEther('0.0015'), token: USDT, approved: true },
    { label: '0x02', commitment: '0x02', value: parseEther('0.003'), token: USDT, approved: false },
    { label: '0x03', commitment: '0x03', value: parseEther('0.01'), approved: true },
  ]);
  await act(async () => root.render(createElement(PrivatePay)));
  await vi.waitFor(() => expect(page.querySelector('[role=alert]')?.textContent).toContain('Nym'));
  expect(page.querySelector('#pay-me + button')).toBeNull();
  await click('#check-pay');
  await vi.waitFor(() => expect(page.querySelector('#pay-me + button')).toBeTruthy());
  const balances = page.querySelectorAll('.note-balances div');
  expect([...balances].map((b) => b.querySelector('h3')?.textContent)).toEqual(['0.01', '0.0045']);
  expect(balances[0].textContent).toContain('BNB');
  expect(balances[0].textContent).toContain('1 of 1 approved');
  expect(balances[1].textContent).toContain('USDT');
  expect(balances[1].textContent).toContain('1 of 2 approved');
});
