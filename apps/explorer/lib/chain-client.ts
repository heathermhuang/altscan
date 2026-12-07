/**
 * Client-safe chain config for 'use client' components.
 * Uses NEXT_PUBLIC_CHAIN and NEXT_PUBLIC_SITE_* (lib/site-identity.ts), inlined at build time by Next.js.
 */
import { getChainConfig, type ChainConfig, type ChainTheme, type ChainFeatures } from '@altscan/chain-config'
import { applySiteIdentity, SITE_ENV } from './site-identity'

export const chainConfig: ChainConfig = applySiteIdentity(getChainConfig(process.env.NEXT_PUBLIC_CHAIN), SITE_ENV)

// Re-export types for convenience
export type { ChainConfig, ChainTheme, ChainFeatures }
