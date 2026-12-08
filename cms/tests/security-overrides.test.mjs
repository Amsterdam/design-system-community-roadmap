import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const strapiRequire = createRequire(
  realpathSync(new URL('../node_modules/@strapi/strapi/package.json', import.meta.url)),
)
const coreRequire = createRequire(strapiRequire.resolve('@strapi/core/package.json'))
const adminRequire = createRequire(strapiRequire.resolve('@strapi/admin/package.json'))
const transferRequire = createRequire(strapiRequire.resolve('@strapi/data-transfer/package.json'))

test('glob honors absolute exclusions when the project directory contains braces', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'roadmap-glob-{7,8}-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  await writeFile(join(directory, 'keep.txt'), 'public')
  await writeFile(join(directory, 'skip.log'), 'excluded')

  const files = await coreRequire('glob').glob('*', {
    cwd: directory,
    ignore: ['/skip.log'],
    root: directory,
  })
  assert.deepEqual(files, ['keep.txt'])
})

for (const gzip of [false, true]) {
  test(
    `Strapi reads metadata and all entities from a ${gzip ? 'compressed' : 'plain'} backup`,
    { timeout: 10000 },
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'roadmap-backup-test-'))
      t.after(() => rm(directory, { force: true, recursive: true }))
      await mkdir(join(directory, 'entities'))
      const metadata = { createdAt: '2026-12-07T00:00:00.000Z', strapi: { version: '5.65.0' } }
      const entities = [
        { data: { title: 'First idea' }, type: 'api::idea.idea' },
        { data: { title: 'Second idea' }, type: 'api::idea.idea' },
      ]
      await writeFile(join(directory, 'metadata.json'), JSON.stringify(metadata))
      await writeFile(
        join(directory, 'entities', 'entities_00001.jsonl'),
        entities.map((entity) => JSON.stringify(entity)).join('\n') + '\n',
      )
      const archive = join(directory, gzip ? 'backup.tar.gz' : 'backup.tar')
      await transferRequire('tar').c({ cwd: directory, file: archive, gzip }, ['metadata.json', 'entities'])

      const provider = strapiRequire('@strapi/data-transfer').file.providers.createLocalFileSourceProvider({
        compression: { enabled: gzip },
        encryption: { enabled: false },
        file: { path: archive },
      })
      await provider.bootstrap()
      assert.deepEqual(await provider.getMetadata(), metadata)
      assert.deepEqual(await Array.fromAsync(provider.createEntitiesReadStream()), entities)
    },
  )
}

// Covers only broadcast-channel's Node method. React Query uses the package solely in its
// experimental browser broadcast client, which Strapi does not import.
test("React Query's broadcast-channel delivers messages through its Node method", { timeout: 10000 }, async (t) => {
  const queryRequire = createRequire(adminRequire.resolve('react-query/package.json'))
  const { BroadcastChannel } = queryRequire('broadcast-channel')
  const name = `roadmap-security-test-${randomUUID()}`
  const sender = new BroadcastChannel(name, { type: 'node' })
  const receiver = new BroadcastChannel(name, { type: 'node' })
  t.after(() => Promise.all([sender.close(), receiver.close()]))
  const received = new Promise((resolve) => {
    receiver.onmessage = resolve
  })
  const message = { queryHash: 'ideas', type: 'queryUpdated' }
  await sender.postMessage(message)
  assert.deepEqual(await received, message)
})

test('Strapi MCP server initializes over the patched Node adapter', { timeout: 10000 }, async (t) => {
  const { McpServer } = coreRequire('@modelcontextprotocol/server')
  const { NodeStreamableHTTPServerTransport } = coreRequire('@modelcontextprotocol/node')
  const mcp = new McpServer({ name: 'roadmap-security-test', version: '1.0.0' })
  const transport = new NodeStreamableHTTPServerTransport({ enableJsonResponse: true })
  t.after(() => mcp.close())
  await mcp.connect(transport)
  const server = createServer((request, response) => {
    transport.handleRequest(request, response).catch((error) => response.destroy(error))
  })
  t.after(() => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const response = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        capabilities: {},
        clientInfo: { name: 'roadmap-security-test', version: '1.0.0' },
        protocolVersion: '2025-11-25',
      },
    }),
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(response.status, 200)
  const message = await response.json()
  assert.equal(message.id, 1)
  assert.equal(message.result.serverInfo.name, 'roadmap-security-test')
})
