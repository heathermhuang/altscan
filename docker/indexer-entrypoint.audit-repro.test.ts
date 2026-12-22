import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdtemp, writeFile, readFile, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * AUDIT REPRO (2026-12-20 audit, finding 23, entrypoint facet). Runs the real
 * docker/indexer-entrypoint.sh with START_BLOCK=tip against a 127.0.0.1 stub, with a
 * `node` shim first on PATH that records its argv (what `ps` / /proc/<pid>/cmdline
 * expose) before exec'ing the real node. The URL key is a fake marker. Expected to FAIL.
 */
const ENTRYPOINT = fileURLToPath(new URL('./indexer-entrypoint.sh', import.meta.url))
const FAKE_KEY = 'FAKE-NOT-A-SECRET-KEY-entry'
let server: http.Server
let dir: string

beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x2710' }))
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  dir = await mkdtemp(join(tmpdir(), 'altscan-entry-audit-'))
  await writeFile(join(dir, 'node'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${dir}/argv.log"; done\nexec "${process.execPath}" "$@"\n`)
  await chmod(join(dir, 'node'), 0o755)
})
afterAll(async () => {
  await new Promise(r => server.close(r))
  await rm(dir, { recursive: true, force: true })
})

describe('AUDIT finding 23 — START_BLOCK=tip puts the RPC URL in argv', () => {
  it('[FAILS] the resolved RPC URL never appears in a child process argv', async () => {
    const { port } = server.address() as AddressInfo
    const url = `http://127.0.0.1:${port}/v2/${FAKE_KEY}`
    const out = await new Promise<string>((resolve, reject) => {
      execFile('sh', [ENTRYPOINT, 'sh', '-c', 'printf %s "$START_BLOCK"'], {
        env: { PATH: `${dir}:${process.env.PATH}`, START_BLOCK: 'tip', CHAIN: 'bnb', BNB_RPC_URL: url },
      }, (err, stdout, stderr) => (err ? reject(new Error(stderr || String(err))) : resolve(stdout)))
    })
    expect(out).toContain('9000') // 0x2710 - 1000 lookback: the entrypoint really ran against the stub
    const argv = await readFile(join(dir, 'argv.log'), 'utf8')
    expect(argv.includes(FAKE_KEY), 'RPC URL (with key) passed as a node argv element').toBe(false)
  })
})
