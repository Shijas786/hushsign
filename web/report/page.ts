import { encodeFunctionData, type Address, type Hex } from 'viem';
import { askChain, connect, mailPut } from '../src/core/net';
import { safeAbi } from '../src/core/safe';
import { randomHex } from '../src/core/seal';

type Call = { method: string; params: unknown[] };
export type Sample = { flow: string; route: 'nym' | 'direct'; ms: number };

const NODE = 'https://bsc-testnet-rpc.publicnode.com';

async function direct(calls: Call[]) {
  const body = JSON.stringify(calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c })));
  const r = await fetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const out = await r.json();
  if (!Array.isArray(out) || out.length !== calls.length) throw new Error('The node sent an incomplete answer.');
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
      samples.push(await timed(flow, 'nym', () => askChain(flow, calls)));
      samples.push(await timed(flow, 'direct', () => direct(calls)));
    }
    samples.push(await timed('Leave a sealed message', 'nym', () => mailPut(room, randomHex(400))));
  }
  return samples;
}

Object.assign(window, { measure });
