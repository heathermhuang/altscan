import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'
import { getExplorer } from '../../../../lib/db'
import { json } from '../../../../lib/http'
import { canWrite } from '../../../../lib/rbac'
import { renderApi } from '../../../../lib/upstream'

export const prerender = false

/** Raw Render bodies: repo, build commands, account id, commit messages. Not for viewers. */
export const GET: APIRoute = async ({ params, locals }) => {
  if (!canWrite(locals.member.role)) return json({ error: 'forbidden: read-only role' }, 403)
  const explorer = await getExplorer(env, params.id!, locals.member.tenantId)
  if (!explorer) return json({ error: 'unknown explorer' }, 404)

  const services = [
    { label: 'web', id: explorer.renderWebId },
    { label: 'indexer', id: explorer.renderIndexerId },
  ].filter((s): s is { label: string; id: string } => !!s.id)

  const details = await Promise.all(
    services.map(async (s) => ({
      service: s.label,
      info: (await renderApi(env, `/services/${s.id}`)).body,
      deploys: (await renderApi(env, `/services/${s.id}/deploys?limit=3`)).body,
    })),
  )
  return json({ id: explorer.id, services: details })
}
