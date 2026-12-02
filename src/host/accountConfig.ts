/**
 * Where Clowder accounts live (Supabase). Both values are public by design:
 * the publishable key only allows what the database's row-level security
 * permits, and it ships inside every copy of the app.
 *
 * Empty = accounts aren't set up in this build: the app skips the sign-in
 * screen (development builds). Release builds must have both.
 *
 * CLOWDER_SUPABASE_URL / CLOWDER_SUPABASE_KEY override these for testing
 * against another project.
 */
export const SUPABASE_URL = "https://qutiabcfujyjfuewkqjh.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_nIV55KHEIdR-LQbkr6aQXw_TqbPuJJe";
