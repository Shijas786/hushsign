import { Buffer } from 'buffer';

/** The proving libraries expect Node's Buffer. Import this before them. */
(globalThis as { Buffer?: unknown }).Buffer ??= Buffer;
