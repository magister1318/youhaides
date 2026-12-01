/** Public OAuth application ID, supplied by the desktop build when device flow is enabled. */
export const githubClientId = process.env.YOUHANESS_GITHUB_CLIENT_ID?.trim() ?? "";
export const phoneGithubClientId = process.env.YOUHANESS_GITHUB_APP_CLIENT_ID?.trim() ?? "";
export const phoneGithubSlug = process.env.YOUHANESS_GITHUB_APP_SLUG?.trim() ?? "";
export const phonePwaUrl = process.env.YOUHANESS_PWA_URL?.trim() || process.env.YOUHANESS_COMPILED_PWA_URL?.trim();
