// Where the fallback PAT lives in the macOS Keychain. Shared with the UI, which shows the setup command; `-U` lets it
// replace a PAT ADO no longer accepts.
export const KEYCHAIN_SERVICE = "claude-code-factory";
export const KEYCHAIN_ACCOUNT = "ado-pat";
export const PAT_SETUP_COMMAND = `security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w`;
