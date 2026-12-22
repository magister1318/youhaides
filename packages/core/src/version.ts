/** This release. `node scripts/set-version.mjs <version>` changes it here and in every package and desktop file. */
export const VERSION = "1.6.0";
/** The desktop app passes its own version; the constant is for running from source. */
export const APP_VERSION = process.env.YOUHANESS_APP_VERSION ?? VERSION;
