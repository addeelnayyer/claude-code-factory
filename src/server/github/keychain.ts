// Where the fallback GitHub PAT lives in the macOS Keychain, under its own service so it never mixes with ADO's. Shared
// with the UI, which shows the setup command; `-U` lets it replace a PAT GitHub no longer accepts.
export const KEYCHAIN_SERVICE = "claude-code-factory-github";
export const KEYCHAIN_ACCOUNT = "github-pat";
export const PAT_SETUP_COMMAND = `security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w`;
