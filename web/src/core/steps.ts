import type { Hex } from 'viem';

/** Reports the work under way: a step's `doing` text, or detail about the current step. `tx` is the step's own transaction. */
export type Stage = (text: string, tx?: Hex) => void;
export type Step = { doing: string; done: string; usual?: string };

export const STEPS = {
  keys: { doing: 'Preparing your private keys', done: 'Private keys ready' },
  account: { doing: 'Creating your private account on BNB Chain', done: 'Private account created on BNB Chain', usual: '10 to 30 seconds' },
  viewing: { doing: 'Publishing your viewing key', done: 'Viewing key published', usual: 'about 10 seconds' },
  registered: { doing: 'Checking your registration', done: 'Registration confirmed', usual: 'about 10 seconds' },
  signers: { doing: 'Checking the signers', done: 'Signers checked' },
  safe: { doing: 'Creating the Safe on BNB Chain', done: 'Safe created on BNB Chain', usual: 'about 10 seconds' },
  room: { doing: 'Updating the room', done: 'Room updated' },
  payees: { doing: 'Checking who can be paid privately', done: 'Everyone can be paid privately' },
  pool: { doing: 'Reading the private pool', done: 'Private pool read', usual: '10 to 30 seconds' },
  notes: { doing: 'Making a private note for each person', done: 'Private notes made in this browser' },
  number: { doing: 'Checking the Safe and payment number', done: 'Safe and payment number checked' },
  slip: { doing: 'Delivering the sealed slip', done: 'Sealed slip delivered' },
  check: { doing: 'Checking the Safe and approvals', done: 'Safe and approvals checked' },
  pay: { doing: 'Sending payroll to BNB Chain', done: 'BNB Chain confirmed the payment', usual: 'about 10 seconds' },
  proof: { doing: 'Proving the money is yours', done: 'Proof made in this browser', usual: 'about 10 seconds' },
  relay: { doing: 'Sending from a separate Nym identity', done: 'Relayer received the withdrawal' },
  confirm: { doing: 'Waiting for the relayer and BNB Chain', done: 'BNB Chain confirmed the withdrawal' },
  exit: { doing: 'Sending the exit to BNB Chain', done: 'BNB Chain confirmed the exit' },
} satisfies Record<string, Step>;

const S: Record<keyof typeof STEPS, Step> = STEPS;
export const PLANS = {
  setUp: [S.pool, S.keys, S.account, S.viewing, S.registered],
  createSafe: [S.signers, S.safe, S.room],
  propose: [S.number, S.slip],
  proposePrivate: [S.payees, S.pool, S.notes, S.number, S.slip],
  pay: [S.check, S.pay, S.room],
  withdraw: [S.pool, S.proof, S.relay, S.confirm],
  exit: [S.pool, S.proof, S.exit],
};

export type Mark = { step: number; from: number; to?: number; tx?: Hex; detail?: string };

/** Moves to the step named by `text`. Anything else is detail about the step under way. */
export function advance(marks: Mark[], plan: Step[], text: string, tx: Hex | undefined, now: number): Mark[] {
  const step = plan.findIndex((s) => s.doing === text);
  const last = marks[marks.length - 1];
  if (last && (step < 0 || step === last.step)) {
    return [...marks.slice(0, -1), { ...last, ...(tx && { tx }), ...(step < 0 && { detail: text }) }];
  }
  if (step < 0) return marks;
  return [...finish(marks, now).filter((m) => m.step < step), { step, from: now, tx }];
}

export const finish = (marks: Mark[], now: number) => marks.map((m) => (m.to ? m : { ...m, to: now }));
