/**
 * The only Nym entry gateways this site may contact. Each has a different operator, and any one is enough.
 * `connect-src` in vercel.json must list the same hosts. A test checks that.
 */
export const GATEWAYS = [
  { host: 'exits-nl-15.aurorasky.org', identity: '4UR64qRtNEsKnA8855EUJYCmAgSErKeaakwfnon3hFh2' },
  { host: 'nym-exit-de02.hermes-stakepool.de', identity: '6sL9w3iRYaf599rQ5QzGfecG8yoH9zci1BsbMqR6uyQP' },
  { host: 'exit-node.finland-24.nym.cat', identity: '9UuvMCcecxNNTAhtRQPvc28XSRGWS4ny1DfMj1ninUrN' },
  { host: 'ch1.oceanus-nym-vpn-exit.ch', identity: '9ZmhwnWhWqsQrMBV9XUwUZJSYNr57jN6NTrEZPiD1RwL' },
  { host: 'gateway26.petroff-staking.space', identity: '4guGXvkFNN6He39aBKyhyWDeALijQBioEFaN3QENSnXk' },
  { host: 'nym-exit.node1.vinlexnodes.xyz', identity: 'EZLFq5HGXFKRpxu78nVjf7kuuUaKPLAbezR6mXbZrP6y' },
];
