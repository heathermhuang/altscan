import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Runs the real entrypoint against a local stub node. RPC URLs often carry a provider key, and a
// process's arguments are readable by every user on the machine (`ps`, /proc/<pid>/cmdline).
const ENTRYPOINT = fileURLToPath(new URL('./indexer-entrypoint.sh', import.meta.url))
const KEY = 'FAKEKEY0123456789'
let server: http.Server
let port: number
let dir: string

beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x2710' })) // 10,000
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
  // A `node` first on PATH that records its arguments, then runs the real one.
  dir = await mkdtemp(join(tmpdir(), 'altscan-entrypoint-'))
  await writeFile(join(dir, 'node'), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${dir}/argv.log"\nexec "${process.execPath}" "$@"\n`)
  await chmod(join(dir, 'node'), 0o755)
})
afterAll(async () => {
  await new Promise((r) => server.close(r))
  await rm(dir, { recursive: true, force: true })
})

function run(chain: 'bnb' | 'eth', url: string): Promise<{ failed: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('sh', [ENTRYPOINT, 'sh', '-c', 'printf "start=%s" "$START_BLOCK"'], {
      env: {
        NODE_ENV: 'test',
        PATH: `${dir}:${process.env.PATH}`,
        START_BLOCK: 'tip',
        CHAIN: chain,
        [chain === 'eth' ? 'ETH_RPC_URL' : 'BNB_RPC_URL']: url,
      },
    }, (err, stdout, stderr) => resolve({ failed: err !== null, stdout, stderr }))
  })
}

describe('START_BLOCK=tip', () => {
  it.each(['bnb', 'eth'] as const)('%s: resolves the start block without putting the RPC URL in a process argument', async (chain) => {
    const { stdout } = await run(chain, `http://127.0.0.1:${port}/v2/${KEY}`)
    expect(stdout).toContain('start=9000')
    const argv = await readFile(join(dir, 'argv.log'), 'utf8')
    expect(argv).toContain('eth_blockNumber') // the shim did record the lookup
    expect(argv).not.toContain(KEY)
  })

  // fetch quotes the URL it was given when it refuses it.
  it.each([
    ['a URL with no scheme', `rpc.example/v2/${KEY}`],
    ['a URL with a username and password', `http://user:${KEY}@127.0.0.1:1/`],
  ])('%s: fails without printing the URL', async (_name, url) => {
    const { failed, stdout, stderr } = await run('bnb', url)
    expect(failed).toBe(true)
    expect(stderr).toContain('tip lookup failed')
    expect(stdout + stderr).not.toContain(KEY)
  })
})
