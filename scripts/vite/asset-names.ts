/**
 * Part of every file name in assets/. A browser that cached the app's page under an asset's address keeps it for a year
 * (ADR-012), and a chunk that did not change keeps its name from release to release. Changing this gives every file a new
 * address. Change it only to leave such a cache behind: every visitor downloads everything again.
 */
export const ASSET_EPOCH = "e2";

export const assetNames = {
  entryFileNames: `assets/[name]-${ASSET_EPOCH}-[hash].js`,
  chunkFileNames: `assets/[name]-${ASSET_EPOCH}-[hash].js`,
  assetFileNames: `assets/[name]-${ASSET_EPOCH}-[hash][extname]`,
};
