# Runs the second signer beside the mailbox and restarts it if it stops. The mailbox stays in charge.
if [ -n "$COSIGNER_KEY" ]; then
  (while sleep 3; do node /app/cosigner.mjs; done) &
fi
exec hushsign-mailbox
