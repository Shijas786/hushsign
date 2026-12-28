import { encodeFunctionData, erc20Abi, type Address, type Hex } from 'viem';
import { askChain, connect, mailPut } from '../src/core/net';
import { safeAbi, USDT } from '../src/core/safe';
import { randomHex } from '../src/core/seal';

type Call = { method: string; params: unknown[] };
export type Sample = { flow: string; route: 'nym' | 'direct'; ms: number };

const NODE = 'https://bsc-testnet-rpc.publicnode.com';

function validate(out: unknown, calls: Call[]) {
  if (!Array.isArray(out) || out.length !== calls.length || out.some(r => r.error || r.result == null)) {
    throw new Error(`Missing RPC result for ${calls.map(c => c.method).join(', ')}.`);
  }
}

async function direct(calls: Call[]) {
  const body = JSON.stringify(calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c })));
  const r = await fetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal:AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Public node returned HTTP ${r.status}`);
  validate(await r.json(), calls);
}

async function timed(flow: string, route: Sample['route'], run: () => Promise<unknown>): Promise<Sample> {
  const t = performance.now();
  await run();
  return { flow, route, ms: Math.round(performance.now() - t) };
}

/** The same BNB Chain calls the app makes, sent both ways in turn from one browser. */
async function measure(safe: Address, tx: Hex, rounds: number): Promise<Sample[]> {
  const read = (functionName: 'getOwners' | 'getThreshold' | 'nonce') =>
    ({ method: 'eth_call', params: [{ to: safe, data: encodeFunctionData({ abi: safeAbi, functionName }) }, 'latest'] });
  const flows: Record<string, Call[]> = {
    'Read a Safe': [read('getOwners'), read('getThreshold'), read('nonce'), { method: 'eth_getBalance', params: [safe, 'latest'] }],
    'Look up a payment': [{ method: 'eth_getTransactionByHash', params: [tx] }, { method: 'eth_getTransactionReceipt', params: [tx] }],
    'Identify a Safe': [{ method: 'eth_getCode', params: [safe, 'latest'] }, { method: 'eth_getStorageAt', params: [safe, '0x0', 'latest'] }],
    'Check USDT balance': [{ method: 'eth_call', params: [{ to: USDT, data: encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [safe] }) }, 'latest'] }],
    'Read the gas price': [{ method: 'eth_gasPrice', params: [] }],
    'Prepare a transaction': [
      { method: 'eth_getTransactionCount', params: [safe, 'pending'] }, { method: 'eth_gasPrice', params: [] },
      { method: 'eth_estimateGas', params: [{ to: safe, data: '0x' }] },
    ],
  };
  await connect();
  const samples: Sample[] = [];
  const room = randomHex(32);
  for (let i = 0; i < rounds; i++) {
    for (const [flow, calls] of Object.entries(flows)) {
      const routed = async () => validate(await askChain(flow, calls), calls);
      for (const route of (i % 2 ? ['direct','nym'] : ['nym','direct']) as Sample['route'][]) {
        samples.push(await timed(flow, route, route === 'nym' ? routed : () => direct(calls)));
      }
    }
    samples.push(await timed('Leave a sealed message', 'nym', () => mailPut(room, randomHex(400))));
  }
  return samples;
}

Object.assign(window, { measure });
