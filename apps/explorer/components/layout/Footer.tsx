import Link from 'next/link'
import { NetworkSwitcher } from './NetworkSwitcher'
import { chainConfig } from '@/lib/chain'
import { site } from '@/lib/site-identity'
import { AdReserve } from '@/components/ads/AdReserve'
import { getSetting } from '@/lib/settings'
import { resolveFooterText, resolveLinks } from '@/lib/settings-defaults'
import { CHAINS } from '@altscan/chain-config'

// The chain whose site peerUrl points at, so the link text and href cannot disagree.
const peer = Object.values(CHAINS).find(c => `https://${c.domain}` === chainConfig.peerUrl)

function FooterLogo() {
  return (
    <span className="mark">
      <svg viewBox="0 0 36 36" fill="none" className="w-6 h-6" aria-hidden="true">
        <path
          d="M18 2L33 10.5V25.5L18 34L3 25.5V10.5L18 2Z"
          fill="currentColor"
          fillOpacity="0.1"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <line x1="9"  y1="18" x2="27" y2="18" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <line x1="12" y1="13" x2="24" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.4" />
        <line x1="12" y1="23" x2="24" y2="23" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.4" />
        <circle cx="18" cy="18" r="2.5" fill="currentColor" />
      </svg>
    </span>
  )
}

export async function Footer() {
  const [linksOverride, footerOverride] = await Promise.all([
    getSetting('links'),
    getSetting('footer'),
  ])
  const quickLinks = resolveLinks(linksOverride, site.hostedNetwork)
  const { tagline, notAffiliatedWith } = resolveFooterText(footerOverride, chainConfig)

  return (
    <footer className="ft">
      {/* The footer ad variant is styled for a dark surface (translucent gray-950): --band stays dark
          in both schemes, where --ink turns near-white in dark. */}
      <div className="bg-band">
        <AdReserve
          context="footer"
          placement="footer_strip"
          variant="footer"
        />
      </div>

      {/* Attribution bar: the maintainer (site.maintainer), Altscan, and the sister explorer */}
      <div className="border-b border-hair">
        <div className="ft-in">
          <div className="flex items-center gap-3">
            <FooterLogo />
            <div>
              <p className="ft-b">{chainConfig.brandDomain}</p>
              <p className="text-mut text-xs">{tagline}</p>
            </div>
          </div>
          <div className="md:text-right">
            {site.maintainer && (
              <>
                <p className="k text-[11px] mb-0.5">Maintained by</p>
                {site.maintainer.url ? (
                  <a
                    href={site.maintainer.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ft-a"
                  >
                    {site.maintainer.name}
                  </a>
                ) : (
                  <p className="ft-a">{site.maintainer.name}</p>
                )}
              </>
            )}
            <a
              href="https://altscan.io"
              target="_blank"
              rel="noopener noreferrer"
              className="ft-a2"
            >
              Powered by Altscan ↗
            </a>
            {/* Server-rendered, so crawlers see it on every page. The NetworkSwitcher's link to the
                other site renders only after a click, and otherwise only the homepage links there. */}
            {peer && (
              <a
                href={chainConfig.peerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ft-a2"
              >
                Sister explorer: {peer.brandDomain} ({peer.name}) ↗
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Links + network switcher + copyright */}
      <div className="ft-in">
        <div className="ft-l">
          {quickLinks.map((l) =>
            l.href.startsWith('/') ? (
              <Link key={`${l.label}-${l.href}`} href={l.href}>
                {l.label}
              </Link>
            ) : (
              <a
                key={`${l.label}-${l.href}`}
                href={l.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {l.label} ↗
              </a>
            ),
          )}
        </div>
        <div className="flex items-center gap-4">
          <NetworkSwitcher direction="up" />
          <p className="font-mono text-xs text-mut">
            &copy; {new Date().getFullYear()} {chainConfig.brandDomain} &middot; Not affiliated with {notAffiliatedWith}
          </p>
        </div>
      </div>
    </footer>
  )
}
