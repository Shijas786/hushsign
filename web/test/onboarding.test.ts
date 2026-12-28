// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { parseEther } from 'viem';
import { Home } from '../src/Home';
import { payroll, Verify } from '../src/Records';
import { Dashboard } from '../src/Dashboard';
import { NewPayment } from '../src/NewPayment';
import { PrivatePay } from '../src/PrivatePay';
import { RoomPage, type RoomModel } from '../src/RoomPage';
import * as rooms from '../src/useRoom';
import { lockWallet, protectWallet, savedRooms, saveRoom, unlocked, withdrawals } from '../src/core/local';
import { newSecret } from '../src/core/seal';
import { WalletGate } from '../src/WalletGate';
import { USDT } from '../src/core/safe';
import { exit, isSetUp, received, setUp, withdraw } from '../src/core/private';
import { verifyPayment } from '../src/core/verify';
import { client } from '../src/core/chain';

vi.mock('../src/core/verify', () => ({ verifyPayment: vi.fn() }));
vi.mock('../src/core/private', () => ({
  warm: vi.fn(), isSetUp: vi.fn(), setUp: vi.fn(), received: vi.fn(),
  exit: vi.fn(), withdraw: vi.fn(),
}));

let root: Root;
let page: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(client, 'getGasPrice').mockResolvedValue(100000000n);
  lockWallet();
  localStorage.clear();
  page = document.createElement('div');
  root = createRoot(page);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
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
  expect(page.querySelector('dialog .fee')?.textContent).toContain('0.1% plus estimated gas');
  expect(page.querySelector('dialog .fee b')?.textContent).toBe('0.9989 BNB');
  expect(page.querySelector('dialog .fee')?.textContent).toContain('0.0011 BNB');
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

test('links to the requested slip, flags failed scans and skips unsynced rooms', async () => {
  await protectWallet('test password');
  const secret = newSecret();
  const safe = `0x${'12'.repeat(20)}` as const;
  const hash = `0x${'aa'.repeat(32)}` as const;
  await saveRoom({secret, name:'August', safe});
  await saveRoom({secret:newSecret(), name:'July', safe, pending:[{kind:'safe', safe}]});
  await saveRoom({secret:newSecret(), name:'June'});
  const scan = vi.spyOn(rooms,'checkRoom').mockImplementation(async id => {
    if (id !== secret) throw new Error('Nym did not connect');
    return [{hash, nonce:4, currency:'USDT', value:parseEther('5').toString(), signed:1, threshold:2}];
  });
  await act(async () => root.render(createElement(Dashboard,{activity:false,lock:vi.fn()})));
  expect(scan).not.toHaveBeenCalled();
  await click('.inbox button');
  expect(scan).toHaveBeenCalledTimes(2);
  expect(page.querySelector('.sync-issue')?.textContent).toContain('June');
  const link = page.querySelector('.request');
  expect(link?.getAttribute('href')).toBe(`#/room/${secret}/${hash}`);
  expect(link?.textContent).toContain('5 USDT');
  expect(link?.textContent).toContain('1 of 2 signed');
});

test('opens the selected slip first and guides the signer through a queued approval', async () => {
  await protectWallet('test password');
  const secret = newSecret();
  const safe = `0x${'12'.repeat(20)}` as const;
  const owner = `0x${'34'.repeat(20)}` as const;
  const slips = [0,1].map(nonce => ({
    hash:`0x${String(nonce).repeat(64)}`, payment:{safe,nonce,to:owner,value:'12'},
    sigs:[], sent:[], moves:[{kind:'propose',by:owner,seq:nonce}],
  }));
  const model = {
    loaded:true, account:{address:owner}, address:safe, room:{members:[],slips},
    safe:{owners:[owner],threshold:1,nonce:0,balance:100n},
  } as unknown as RoomModel;
  vi.spyOn(rooms,'useRoom').mockReturnValue(model);
  const render = () => act(async () => root.render(createElement(RoomPage,{secret, selected:slips[1].hash})));
  await render();
  expect(page.querySelector('.slip-heading')?.textContent).toContain('0001');
  expect(page.querySelector('.guide [aria-current]')?.textContent).toContain('Approve');
  expect(page.querySelector('.guide p')?.textContent).toContain('0001');
  model.safe!.balance = 1n;
  await render();
  expect(page.querySelector('.guide [aria-current]')?.textContent).toContain('Approve');
  expect(page.querySelector('.guide p')?.textContent).toContain('sign now');
  model.room.slips[1].sigs.push({by:owner,sig:'0xab',at:1});
  await render();
  expect(page.querySelector('.guide [aria-current]')?.textContent).toContain('Fund Safe');
  model.safe!.balance = 100n;
  await render();
  expect(page.querySelector('.guide p')?.textContent).toContain('queued');
  expect(page.querySelector('.stamp')).toBeNull();
  slips[0].moves.push({kind:'refuse',by:owner,seq:2});
  await render();
  expect(page.querySelector('.guide [aria-current]')?.textContent).toContain('Prepare');
  expect(page.querySelector('.guide p')?.textContent).toContain('New payment to fill missing Nº 0000');
});

test('does not stamp a payroll when verification is unavailable', async () => {
  vi.mocked(verifyPayment).mockRejectedValueOnce(new Error('Nym did not connect'));
  await act(async () => root.render(createElement(Home)));
  expect(page.querySelectorAll('.hero a[href="#receipt"]')).toHaveLength(1);
  expect(page.querySelector('.shortcuts a[href="#receipt"]')?.textContent).toBe('Verify a payroll');
  expect(verifyPayment).not.toHaveBeenCalled();
  await click('#check-payroll');
  expect(page.querySelector('[role=alert]')?.textContent).toContain('Nym');
  expect(page.querySelector('.stamp')).toBeNull();
  expect(page.querySelector('.verification-route')).toBeNull();
  expect(savedRooms()).toHaveLength(0);
  expect(localStorage.length).toBe(0);
});

test('loads a payroll without a wallet and shows only that verification’s measured reads', async () => {
  const address = `0x${'12'.repeat(20)}` as const;
  vi.mocked(verifyPayment).mockResolvedValueOnce({
    safe:address, to:address, value:1n, owners:[address], signers:[address], threshold:1, block:750n,
    batches:[{what:'Payment and receipt',count:2,ms:123},{what:'Safe contract',count:2,ms:2300}],
  });
  await act(async () => root.render(createElement(Verify, {initial:''})));
  await click('.blank button');
  expect(verifyPayment).not.toHaveBeenCalled();
  await click('#check');
  expect(verifyPayment).toHaveBeenCalledWith(payroll);
  const trail = page.querySelector('.verification-route');
  expect(trail?.textContent).toContain('4 chain reads');
  expect(trail?.textContent).toContain('Block 750');
  expect([...trail!.querySelectorAll('code')].map(c => c.textContent)).toEqual(['123 ms','2.30 s']);
  expect(localStorage.length).toBe(0);
  vi.mocked(verifyPayment).mockRejectedValueOnce(new Error('Nym did not connect'));
  await click('#check');
  expect(page.querySelector('.verification-route')).toBeNull();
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

test('shares a registered address only and separates available amounts, pending approvals and fee limits', async () => {
  await protectWallet('test password');
  vi.mocked(isSetUp).mockRejectedValueOnce(new Error('Nym did not connect')).mockResolvedValue(true);
  vi.mocked(received).mockResolvedValue([
    { label: '0x01', commitment: '0x01', value: parseEther('0.0015'), token: USDT, approved: true },
    { label: '0x02', commitment: '0x02', value: parseEther('0.003'), token: USDT, approved: false },
    { label: '0x03', commitment: '0x03', value: parseEther('0.01'), approved: true },
    { label: '0x04', commitment: '0x04', value: 1n, approved: true },
    { label: '0x05', commitment: '0x05', value: parseEther('0.2'), approved: false, approvalUnavailable: true },
  ]);
  await act(async () => root.render(createElement(PrivatePay)));
  await vi.waitFor(() => expect(page.querySelector('[role=alert]')?.textContent).toContain('Nym'));
  expect(page.querySelector('#pay-me + button')).toBeNull();
  await click('#check-pay');
  await vi.waitFor(() => expect(page.querySelector('#pay-me + button')).toBeTruthy());
  const balances = page.querySelectorAll('.note-balances div');
  expect(client.getGasPrice).toHaveBeenCalledOnce();
  expect([...balances].map((b) => b.querySelector('h3')?.textContent)).toEqual(['0.01', '0.0015']);
  expect(balances[0].textContent).toContain('BNB');
  expect(balances[0].textContent).toContain('Approval unknown · 0.2 BNB');
  expect(balances[0].textContent).toContain('Check fees below');
  expect(balances[1].textContent).toContain('USDT');
  expect(balances[1].textContent).toContain('Pending approval · 0.003 USDT');
});
