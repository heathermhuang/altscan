import type { ChainConfig } from '@altscan/chain-config'

/**
 * Who runs this deployment. The hosted sites (bnbscan.com, ethscan.io) are the default, so production needs no
 * env. A self-hosted copy sets SITE_IDENTITY=self (the Docker stack does) and stops presenting itself as the
 * hosted site: its own name and domain, no MDT attribution, no links into the hosted network (status page,
 * changelog, sister explorer, altscan.io's MCP server). The variables are NEXT_PUBLIC_SITE_*, so Next inlines them
 * at build time into server pages and the client bundle alike; the Docker image maps SITE_* onto them.
 */
export interface SiteEnv {
  SITE_IDENTITY?: string
  SITE_NAME?: string
  SITE_DOMAIN?: string
  SITE_MAINTAINER?: string
  SITE_MAINTAINER_URL?: string
  PEER_EXPLORER_URL?: string
}

export interface Site {
  /** True for a self-hosted copy (SITE_IDENTITY=self). */
  selfHosted: boolean
  /** Who maintains the deployment, or null to name no one. */
  maintainer: { name: string; short: string; url: string | null } | null
  /** Whether to link to the hosted network's own services (status page, changelog, altscan.io's MCP server). */
  hostedNetwork: boolean
}

const HOSTED_MAINTAINER = { name: 'Measurable Data Token (MDT)', short: 'MDT', url: 'https://mdt.io' }

const clean = (v: string | undefined) => (v ?? '').trim()

const isSelfHosted = (env: SiteEnv) => clean(env.SITE_IDENTITY) === 'self'

/** Who runs the deployment. Chain-independent, so one value serves server and client alike. */
export function resolveSite(env: SiteEnv): Site {
  if (!isSelfHosted(env)) return { selfHosted: false, maintainer: HOSTED_MAINTAINER, hostedNetwork: true }
  const maintainer = clean(env.SITE_MAINTAINER)
  return {
    selfHosted: true,
    maintainer: maintainer ? { name: maintainer, short: maintainer, url: clean(env.SITE_MAINTAINER_URL) || null } : null,
    hostedNetwork: false,
  }
}

/** The chain config with a self-hosted copy's name, domain and peer in place of the hosted site's. */
export function applySiteIdentity(base: ChainConfig, env: SiteEnv): ChainConfig {
  if (!isSelfHosted(env)) return base
  const name = clean(env.SITE_NAME) || `${base.name} Explorer`
  // A bare host, as chainConfig.domain is everywhere (`https://${domain}`): drop a scheme or trailing slash.
  const domain = clean(env.SITE_DOMAIN).replace(/^https?:\/\//i, '').replace(/\/+$/, '') || 'localhost:3000'
  const peer = clean(env.PEER_EXPLORER_URL).replace(/\/+$/, '')
  return { ...base, brandName: name, brandDomain: name, domain, peerUrl: peer, peerDevUrl: peer }
}

/** " maintained by <name>" for page copy, or "" when the site names no maintainer. */
export function maintainedBy(site: Site): string {
  return site.maintainer ? ` maintained by ${site.maintainer.name}` : ''
}

/** "<brand> by <short maintainer>", or the brand alone. */
export function brandBy(brand: string, site: Site): string {
  return site.maintainer ? `${brand} by ${site.maintainer.short}` : brand
}

/**
 * The variables, each spelled out as `process.env.X`: Next inlines only literal references, so a loop over
 * the keys would read undefined in the client bundle.
 */
export const SITE_ENV: SiteEnv = {
  SITE_IDENTITY: process.env.NEXT_PUBLIC_SITE_IDENTITY,
  SITE_NAME: process.env.NEXT_PUBLIC_SITE_NAME,
  SITE_DOMAIN: process.env.NEXT_PUBLIC_SITE_DOMAIN,
  SITE_MAINTAINER: process.env.NEXT_PUBLIC_SITE_MAINTAINER,
  SITE_MAINTAINER_URL: process.env.NEXT_PUBLIC_SITE_MAINTAINER_URL,
  PEER_EXPLORER_URL: process.env.NEXT_PUBLIC_PEER_EXPLORER_URL,
}

/** This deployment's identity. */
export const site: Site = resolveSite(SITE_ENV)
