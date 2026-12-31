/**
 * Browser sign-in needs an OAuth application registered with the provider, and its login page shows that application's
 * name. Rufa Coder ships none, so a provider offers browser sign-in only when `RUFA_CODER_<NAME>_CLIENT_ID` names one.
 * API keys work without it.
 */
export const oauthClientID = (name: string) => process.env[`RUFA_CODER_${name}_CLIENT_ID`]?.trim() ?? ""
