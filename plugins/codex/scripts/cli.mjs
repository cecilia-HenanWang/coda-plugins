// The plugin's own Codex CLI, as the sign-in runs it. With「多账号」on (the setting `codex.multipleAccounts`), its login adds to
// or updates the managed accounts instead (login.mjs), as does a hosting centre's (`codex.accountHosting` = host); a consumer of the
// centre (remote) has no login of its own to make.
import { isRemoteMode, remoteRefusal, usesManagedStore } from '../lib/config.mjs';

if (isRemoteMode() && process.argv[2] === 'login') { console.error(remoteRefusal); process.exit(1); }
else if (usesManagedStore() && process.argv[2] === 'login') await import('./login.mjs');
else await import('@openai/codex/bin/codex.js');
