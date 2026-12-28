import { ArrowUpRight, Eye, ShieldCheck } from 'lucide-react';
import { Chain } from './ui';

const seen = [
  ['Nym entry gateway', 'Yes', 'No', 'No'],
  ['This site’s host and Nym’s directory', 'Yes', 'No', 'No'],
  ['Hushsign service', 'No', 'Yes', 'Only as an automated signer'],
  ['BNB Chain', 'No', 'Yes', 'No'],
  ['Others in the room', 'No', 'Yes', 'Yes'],
];

export function Protect() {
  return <main className="records protect">
    <div className="page-title"><div><Chain /><h1>What we protect</h1>
      <p>Nym hides where you sign from. Private pay hides who the Safe pays. Amounts stay public.</p>
    </div></div>
    <div className="tests">
      <section>
        <h3><ShieldCheck />Hidden</h3>
        <ul>
          <li><b>Your IP address,</b> from BNB Chain, the Hushsign service and the other signers.</li>
          <li><b>Names, notes and refusals.</b> The browser seals them before they leave. Only people with the room link can read them.</li>
          <li><b>Unsent payments.</b> A payment reaches BNB Chain only when someone sends it.</li>
          <li><b>Who a private payment is for.</b> BNB Chain sees money enter a shared pool, not the person it is for.</li>
        </ul>
      </section>
      <section>
        <h3><Eye />Public on BNB Chain</h3>
        <ul>
          <li><b>The Safe,</b> its owners and its balance.</li>
          <li><b>Every payment sent:</b> each amount and the time. A public payment also shows who was paid.</li>
          <li><b>Every private withdrawal:</b> its amount, time and the address it goes to.</li>
          <li><b>Who has turned on private pay.</b></li>
          <li><b>The wallets that approved it</b> and the wallet that sent it.</li>
        </ul>
      </section>
    </div>
    <section className="seen">
      <h2>Who sees what</h2>
      <table>
        <thead><tr><td /><th scope="col">Your IP</th><th scope="col">Wallet addresses</th><th scope="col">Payment notes</th></tr></thead>
        <tbody>{seen.map(([who, ...cells]) => <tr key={who}><th scope="row">{who}</th>
          {cells.map((c, i) => <td key={i} className={c === 'No' ? 'no' : undefined}>{c}</td>)}</tr>)}</tbody>
      </table>
    </section>
    <section className="limits">
      <h2>Know the limits</h2>
      <div>
        <p><b>Our automated signer can read its room.</b> When you try a public payment with it, it receives that room’s key. Rooms you open with your team stay sealed to us.</p>
        <p><b>Private payments can be guessed.</b> If one deposit and one withdrawal have matching amounts and times, someone can connect them. Our testnet pool is small, so this is easy for now. Waiting longer and using a new address help.</p>
        <p><b>We run the pool’s services.</b> We can refuse approval or a withdrawal. A relayed withdrawal costs 0.1% plus estimated gas. Emergency exit skips approval and the relayer but shows your address and costs test BNB. This site still needs our index and Nym.</p>
        <p><b>The room knows who is paid.</b> Everyone in the room sees the names and addresses on a private slip.</p>
        <p><b>The room link is a key.</b> Anyone who has it can read the room. They can’t approve payments unless they own the Safe.</p>
        <p><b>The service sees timing.</b> It stores sealed messages, with their times and sizes, and passes on blockchain requests. Requests from one visit share a Nym address. Each private withdrawal is sent from a new one, but close timing can still suggest a link.</p>
        <p><b>Other sites see your IP.</b> Links to BscScan, the faucet and Telegram open directly, not through Nym.</p>
        <p><b>If Nym drops, sending stops.</b> Nothing goes direct instead.</p>
        <a href="#/routing">Test it in the routing report <ArrowUpRight size={17} /></a>
      </div>
    </section>
  </main>;
}
