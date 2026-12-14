// Kept for existing runbooks: the same as node scripts/prepare-basemap.mjs north-america.
process.argv[2] ??= 'north-america';
await import('./prepare-basemap.mjs');
