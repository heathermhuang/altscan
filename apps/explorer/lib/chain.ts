import { getChainConfig } from '@altscan/chain-config'
import { applySiteIdentity, SITE_ENV } from './site-identity'

/** Resolved once at module load time. Use CHAIN env var to select chain; SITE_* (lib/site-identity.ts) to rebrand. */
export const chainConfig = applySiteIdentity(getChainConfig(), SITE_ENV)
