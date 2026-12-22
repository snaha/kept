import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { CatalogDatabase } from './catalog-database.js'
import { createCoverStore } from './cover-store.js'
import { musicFolderLinkName } from './music-folders.js'
import { recoverArtwork } from './shared-library.js'
import { uploadedCoverPath } from '../shared/covers.js'

test('migration uses the recorded album folder original before an embedded disc thumbnail', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'kept-cover-')))
  const folder = path.join(dir, 'music')
  const album = path.join(folder, 'release')
  await mkdir(album, { recursive: true })
  const covers = createCoverStore(path.join(dir, 'covers'))
  const database = new CatalogDatabase(path.join(dir, 'library.sqlite'))
  t.after(async () => {
    await database.close()
    await rm(dir, { recursive: true, force: true })
  })
  const file = path.join(dir, 'old.db')
  const legacy = new DatabaseSync(file)
  legacy.exec(`
    CREATE TABLE library(id INTEGER,path TEXT);
    CREATE TABLE album(id TEXT,library_id INTEGER);
    CREATE TABLE item_artwork(item_kind TEXT,item_id TEXT,image_type TEXT,source TEXT,source_path TEXT);
  `)
  const alias = path.join(dir, 'music-alias')
  await symlink(folder, alias, 'dir')
  const combined = path.join(dir, 'previous', 'music-folders')
  const linked = path.join(combined, musicFolderLinkName(folder), 'release', 'cover.jpg')
  const original = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3])
  const thumbnail = await covers.save(Buffer.from([0xff, 0xd8, 0xff, 1]))
  await writeFile(path.join(album, 'cover.jpg'), original)
  await writeFile(path.join(dir, 'outside.jpg'), original)
  await symlink(path.join(dir, 'outside.jpg'), path.join(album, 'link.jpg'))
  const cases = [
    ['moved', combined, linked],
    ['alias', alias, path.join(alias, 'release', 'cover.jpg')],
    ['alias-moved', combined, path.join(combined, musicFolderLinkName(alias), 'release', 'cover.jpg')],
    ['alias-linked', alias, path.join(alias, 'release', 'link.jpg')],
    ['direct', folder, path.join(album, 'cover.jpg')],
    ['escaped', folder, path.join(dir, 'outside.jpg')],
    ['linked', folder, path.join(album, 'link.jpg')],
    ['missing', folder, path.join(album, 'gone.jpg')],
    ['prior', folder, path.join(album, 'cover.jpg')],
  ]
  for (const [index, [id, root, source]] of cases.entries()) {
    legacy.prepare('INSERT INTO library VALUES (?,?)').run(index, root)
    legacy.prepare('INSERT INTO album VALUES (?,?)').run(id, index)
    legacy.prepare("INSERT INTO item_artwork VALUES ('al',?,'primary','folder',?)").run(id, source)
  }
  legacy.close()
  const albums = cases.map(([id]) => ({
    links: [{ sourceId: 'navidrome', externalId: id }],
    tracks: [{ assetId: 'song' }],
  }))
  const options = {
    file,
    folders: [alias, folder],
    store: database.store,
    covers,
    signal: new AbortController().signal,
  }
  const scan = new Map([['song', thumbnail]])
  const previous = { 'al-prior': thumbnail }
  const result = await recoverArtwork(albums, scan, previous, options)
  const response = await covers.respond(uploadedCoverPath(result['al-moved']))
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), original)
  for (const key of ['direct', 'alias', 'alias-moved']) assert.equal(result['al-' + key], result['al-moved'])
  for (const key of ['escaped', 'linked', 'alias-linked', 'missing', 'prior'])
    assert.equal(result['al-' + key], thumbnail)
  const abort = AbortSignal.abort()
  await assert.rejects(recoverArtwork(albums, scan, previous, { ...options, signal: abort }), { name: 'AbortError' })
})
