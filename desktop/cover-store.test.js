import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { uploadedCoverPath } from '../shared/covers.js'
import { MAX_COVER_BYTES, createCoverStore } from './cover-store.js'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const HTTP_OK = 200,
  HTTP_NOT_FOUND = 404

test('a chosen cover is kept once by its bytes and served to the window and to phones', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-covers-')),
    covers = createCoverStore(path.join(directory, 'covers'))
  const server = http.createServer((request, response) => {
    if (!covers.handle(request, response, request.url)) response.end('page')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const id = await covers.save(PNG)
  assert.equal(await covers.save(PNG), id)
  assert.equal(readdirSync(path.join(directory, 'covers')).length, 1)
  const base = `http://127.0.0.1:${server.address().port}`
  for (const response of [await covers.respond(uploadedCoverPath(id)), await fetch(base + uploadedCoverPath(id))]) {
    assert.deepEqual([response.status, response.headers.get('content-type')], [HTTP_OK, 'image/png'])
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG)
  }
  for (const pathname of ['/covers/../library.sqlite', '/covers/', `/covers/${'b'.repeat(64)}`])
    assert.equal((await covers.respond(pathname)).status, HTTP_NOT_FOUND, pathname)
  assert.equal(await (await fetch(`${base}/album`)).text(), 'page')
  await assert.rejects(covers.save(new TextEncoder().encode('<svg onload="x"/>')), /JPEG, PNG or WebP/)
  await assert.rejects(covers.save(new Uint8Array(MAX_COVER_BYTES + 1)), /smaller/)
  await assert.rejects(covers.save('text'), /smaller/)
})

test('server originals larger than the upload limit survive byte for byte', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'kept-original-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const covers = createCoverStore(directory)
  const original = new Uint8Array(MAX_COVER_BYTES + 1)
  original.set(PNG)
  await assert.rejects(covers.save(original), /smaller/)
  const id = await covers.save(original, { serverOriginal: true })
  const response = await covers.respond(uploadedCoverPath(id))
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), original)
})
