import { describe, expect, it } from 'vitest'
import { getChainConfig } from '@altscan/chain-config'
import { applySiteIdentity, brandBy, maintainedBy, resolveSite } from './site-identity'

const bnb = getChainConfig('bnb')
const eth = getChainConfig('eth')

describe('site identity', () => {
  it('keeps the hosted identity when SITE_IDENTITY is unset, whatever else is set', () => {
    // Production sets none of these; a stray SITE_NAME alone must not rebrand bnbscan.com.
    const env = { SITE_NAME: 'Other', SITE_DOMAIN: 'other.example', SITE_MAINTAINER: 'Other' }
    expect(applySiteIdentity(bnb, env)).toBe(bnb)
    const site = resolveSite(env)
    expect(site).toEqual({
      selfHosted: false,
      maintainer: { name: 'Measurable Data Token (MDT)', short: 'MDT', url: 'https://mdt.io' },
      hostedNetwork: true,
    })
    expect(maintainedBy(site)).toBe(' maintained by Measurable Data Token (MDT)')
    expect(brandBy(bnb.brandDomain, site)).toBe('BNBScan.com by MDT')
  })

  it('gives a self-hosted copy a neutral identity by default', () => {
    const env = { SITE_IDENTITY: 'self' }
    const config = applySiteIdentity(eth, env)
    expect(config.brandName).toBe('Ethereum Explorer')
    expect(config.brandDomain).toBe('Ethereum Explorer')
    expect(config.domain).toBe('localhost:3000')
    expect(config.peerUrl).toBe('')
    expect(config.peerDevUrl).toBe('')
    // Everything that is not identity is the chain's own.
    expect(config.chainId).toBe(eth.chainId)
    expect(config.theme).toBe(eth.theme)
    const site = resolveSite(env)
    expect(site).toEqual({ selfHosted: true, maintainer: null, hostedNetwork: false })
    expect(maintainedBy(site)).toBe('')
    expect(brandBy(config.brandDomain, site)).toBe('Ethereum Explorer')
  })

  it('applies the operator\'s name, domain, maintainer and peer', () => {
    const env = {
      SITE_IDENTITY: ' self ',
      SITE_NAME: 'Acme Scan',
      SITE_DOMAIN: 'https://scan.acme.xyz/',
      SITE_MAINTAINER: 'Acme Labs',
      SITE_MAINTAINER_URL: 'https://acme.xyz',
      PEER_EXPLORER_URL: 'https://eth.acme.xyz/',
    }
    const config = applySiteIdentity(bnb, env)
    expect(config.brandDomain).toBe('Acme Scan')
    expect(config.domain).toBe('scan.acme.xyz')
    expect(config.peerUrl).toBe('https://eth.acme.xyz')
    const site = resolveSite(env)
    expect(site.maintainer).toEqual({ name: 'Acme Labs', short: 'Acme Labs', url: 'https://acme.xyz' })
    expect(site.hostedNetwork).toBe(false)
    expect(maintainedBy(site)).toBe(' maintained by Acme Labs')
  })

  it('names a maintainer with no link when only SITE_MAINTAINER is set', () => {
    expect(resolveSite({ SITE_IDENTITY: 'self', SITE_MAINTAINER: 'Acme Labs', SITE_MAINTAINER_URL: '  ' }).maintainer)
      .toEqual({ name: 'Acme Labs', short: 'Acme Labs', url: null })
  })

  it('does not change the shared chain config object', () => {
    applySiteIdentity(bnb, { SITE_IDENTITY: 'self', SITE_NAME: 'Acme Scan' })
    expect(getChainConfig('bnb').brandName).toBe('BNBScan')
  })
})
