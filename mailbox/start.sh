# Runs the second signer and the pool service beside the mailbox and restarts them if they stop. The mailbox stays in charge.
if [ -n "$COSIGNER_KEY" ]; then
  (while sleep 3; do node /app/cosigner.mjs; done) &
fi
if [ -n "$POOL_KEY" ]; then
  (while sleep 3; do node /app/pool.mjs; done) &
fi
exec hushsign-mailbox
