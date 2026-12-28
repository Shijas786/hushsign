import { useState } from 'react';
import { ArrowUpRight, Check, Fingerprint, Globe, LockKeyhole, ShieldCheck } from 'lucide-react';
import { formatEther, type Hex } from 'viem';
import { compareIps, tryBypass, type Call } from './core/net';
import { unit } from './core/safe';
import { verifyPayment, type Proof } from './core/verify';
import { Act, Chain, Copy, Payees, scan, useNet } from './ui';
import './records.css';

export const payroll = '0x234a6f594e9f50f259849193ea924bbef829d2b175354d6dfc04dabab5f91864';

function duration(ms?: number) {
  if (ms === undefined) return 'In flight';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export function VerificationRoute({proof}: {proof: Proof}) {
  const reads = proof.batches.reduce((n, batch) => n + batch.count, 0);
  return <section className="verification-route" aria-label="Verification route">
    <div className="row spread">
      <b><ShieldCheck size={18}/>Verified via Nym</b>
      <span className="eyebrow">{reads} chain reads</span>
    </div>
    <ol>{proof.batches.map(({what, ms}, i) =>
      <li key={i}><span>{what}</span><code>{duration(ms)}</code></li>)}</ol>
    <p>Block {proof.block.toString()} · Timings include connection and retries. Your browser checked the signatures locally.</p>
    <details>
      <summary>What did Nym protect?</summary>
      <p>This tab sent these reads through Nym, not directly to a chain node. The relay sees the queries, not your IP. The site and Nym gateway still see your IP.</p>
      <p>This measures your verification, not how the original payment was sent.</p>
      <a href="#/routing">Inspect requests and compare IPs →</a>
    </details>
  </section>;
}

function Log({calls}: {calls: Call[]}) {
  const [page, setPage] = useState(0);
  const size = 8;
  return <section id="report" className="paper">
    <div className="row spread"><h2>Request log</h2><span className="eyebrow">{calls.length === 500 && 'Latest '}{calls.length} requests</span></div>
    {!calls.length ? <p>Nothing sent yet. Compare IPs or open a room to see its requests here.</p> :
      <ol>{calls.slice(page*size, (page+1)*size).map((c,i) =>
        <li key={calls.length - page*size - i}>
          <span className="time">{new Date(c.at).toLocaleTimeString('en-GB')}</span>
          <span className={`route ${c.route}`}>{c.route === 'nym' ? 'Nym' : 'Direct'}</span>
          <div><b>{c.what}</b><small>{c.to} · {c.why || 'Room and chain traffic must use Nym.'}</small></div>
          <code>{c.blocked ? 'Blocked' : c.ok === false ? 'Failed' : duration(c.ms)}</code>
        </li>)}</ol>}
    {calls.length > size && <div className="row spread">
      <button className="secondary" disabled={!page} onClick={() => setPage(page-1)}>Newer</button>
      <small>{page+1} / {Math.ceil(calls.length / size)}</small>
      <button className="secondary" disabled={(page+1)*size >= calls.length} onClick={() => setPage(page+1)}>Older</button>
    </div>}
  </section>;
}

export function Routing() {
  const [ips, setIps] = useState<Awaited<ReturnType<typeof compareIps>>>();
  const [bypass, setBypass] = useState<{ blocked: boolean; host: string }>();
  const {calls} = useNet();
  const latest = [...calls].reverse();
  const timings: Call[] = [];
  for (const c of latest) {
    if (c.ok && c.route === 'nym' && !timings.some((t) => t.what === c.what)) timings.push(c);
    if (timings.length === 3) break;
  }
  return <main className="records">
    <div className="page-title"><div><Chain /><h1>Routing report</h1>
      <p>Every message and blockchain call in this tab goes through Nym. If the mixnet drops, sending pauses. There’s no direct fallback.</p>
    </div></div>
    <div className="tests">
      <section>
        <h3><Globe />IP visibility</h3>
        <p>Check your IP here and the relay’s IP through Nym. Both checks run only on request, without wallet data.</p>
        <Act secondary id="ips" busy="Asking through Nym…" run={async () => {
          setIps(undefined);
          setIps(await compareIps());
        }}>Compare IPs</Act>
        {ips && <div className="result" id="ip-result" role="status" data-same-echo={ips.sameEcho}>
          Direct: <code>{ips.you}</code><br/>Via Nym and relay: <code>{ips.chain}</code>
          <p>{!ips.sameEcho ? 'Different echo hosts. Use hushsign.vercel.app to compare at the same endpoint.'
            : ips.you === ips.chain ? 'The echo saw the same IP both times.'
            : 'The same IP check saw two different addresses. This measures relay egress, not an RPC provider’s logs.'}</p></div>}
      </section>
      <section>
        <h3><ShieldCheck />Bypass test</h3>
        <p>Try an empty direct request to a BSC endpoint. If the browser allows it, the endpoint sees your IP.</p>
        <Act secondary id="bypass" busy="Checking browser policy…" run={async () => {
          setBypass(undefined);
          setBypass(await tryBypass());
        }}>Try to skip Nym</Act>
        {bypass && <div id="bypass-result" className="result" role="status">
          {bypass.blocked ? <><Check size={16}/> Browser blocked the direct request to {bypass.host}.</> : 'Browser policy did not block the direct request.'}
        </div>}
      </section>
    </div>
    {timings.length > 0 && <section className="timings">
      <span className="caption">Latest via Nym</span>
      {timings.map((t) => <div key={t.what}><b>{duration(t.ms)}</b>{t.what}</div>)}
    </section>}
    <Log calls={latest} />
    <p className="route-links"><a href={`#/verify/${payroll}`}>Check a signed payroll</a>
      <a href="https://github.com/Shijas786/hushsign/blob/main/docs/ROUTING-REPORT.md" target="_blank" rel="noreferrer">Direct vs Nym measurements <ArrowUpRight size={15}/></a></p>
  </main>;
}

function Receipt({proof, tx}: {proof: Proof; tx: string}) {
  return <section className="paper receipt" id="proof" role="status">
    <h2><ShieldCheck />Payment verified</h2>
    <h3>{formatEther(proof.value)} {unit(proof)}</h3>
    <dl>
      {!proof.pays && <><dt>Recipient</dt><dd><code>{proof.to}</code><Copy value={proof.to}/></dd></>}
      <dt>Safe</dt><dd><code>{proof.safe}</code><Copy value={proof.safe}/></dd>
      <dt>Block</dt><dd><a href={scan('tx', tx)} rel="noreferrer" target="_blank">{proof.block.toString()} <ArrowUpRight size={15}/></a></dd>
    </dl>
    {proof.pays && <Payees payment={proof}/>}
    {proof.notes && <p className="hint"><LockKeyhole />The people paid are not shown on chain. The Safe and the amounts are.</p>}
    <div className="tear"/>
    <b>{proof.signers.length} valid signatures</b> · {proof.threshold} of {proof.owners.length} required
    {proof.signers.map((a) => <div className="row signer" key={a}><Check size={16}/><code>{a}</code></div>)}
    <VerificationRoute proof={proof}/>
  </section>;
}

export function Verify({initial}: {initial: string}) {
  const [tx, setTx] = useState(initial);
  const [checking, setChecking] = useState(false);
  const [proof, setProof] = useState<Proof>();
  return <main className="records">
    <div className="page-title"><div><Chain /><h1>Verify a payment</h1></div></div>
    <div className="verify">
      <div className="form">
        <p>Check a Safe payment directly against BNB Chain through Nym. No signing room link or wallet needed.</p>
        <label>Transaction hash<textarea id="tx" spellCheck={false} placeholder="0x…" value={tx} disabled={checking}
          onChange={(e) => { setTx(e.target.value.trim()); setProof(undefined); }} /></label>
        <Act id="check" busy="Checking signatures through Nym…" run={async () => {
          setProof(undefined);
          if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) throw new Error('Enter a full transaction hash: 0x followed by 64 hex characters.');
          setChecking(true);
          try { setProof(await verifyPayment(tx as Hex)); } finally { setChecking(false); }
        }}><Fingerprint />Check on BNB Chain</Act>
        <p className="hint">For BNB and USDT payments and payrolls from Safe 1.4.1 on BSC testnet. Signatures are checked against the owners and approval rule at the payment block.</p>
      </div>
      {proof ? <Receipt proof={proof} tx={tx}/> : <div className="paper blank">
        <Fingerprint size={50} strokeWidth={1.2} />
        <h2>Payment record</h2>
        <p>Check the amount and approvals. Public slips show recipients. Private slips show pool deposits instead.</p>
        {!tx && <button className="secondary" onClick={() => setTx(payroll)}>Load a signed USDT payroll</button>}
      </div>}
    </div>
  </main>;
}
