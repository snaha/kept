// Downloads Chromaprint's fpcalc, which is bundled next to the app to recognise songs by their sound, for the platform
// being built. The version and the checksums come from shared/third-party.js. Nothing is run before its checksum fits.
//   node scripts/fetch-fpcalc.mjs
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { ACOUSTID_APPLICATION_KEY, FPCALC_ARCHIVES, FPCALC_DOWNLOAD, FPCALC_VERSION } from '../../shared/third-party.js'

const EXECUTABLE_MODE = 0o755
const bin = path.join(import.meta.dirname, '..', 'bin')
const name = process.platform === 'win32' ? 'fpcalc.exe' : 'fpcalc'
const out = path.join(bin, name)
const receipt = path.join(bin, 'fpcalc.version')
const archive = FPCALC_ARCHIVES[`${process.env.ND_OS ?? process.platform}-${process.env.ND_ARCH ?? process.arch}`]

if (!ACOUSTID_APPLICATION_KEY) console.log('fpcalc skipped: Kept has no AcoustID application key')
else if (!archive) console.log('fpcalc skipped: none is published for this platform')
else if (existsSync(out) && existsSync(receipt) && readFileSync(receipt, 'utf8') === archive.sha256)
  console.log('fpcalc already present')
else {
  mkdirSync(bin, { recursive: true })
  const work = mkdtempSync(path.join(bin, '.fpcalc-'))
  try {
    const file = path.join(work, archive.name),
      url = `${FPCALC_DOWNLOAD}/${archive.name}`
    console.log('downloading', url)
    execFileSync('curl', ['-sSL', '--fail', '-o', file, url], { stdio: 'inherit' })
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
    if (digest !== archive.sha256) throw new Error(`fpcalc ${FPCALC_VERSION} does not match its checksum (${digest})`)
    execFileSync('tar', ['-xf', file, '-C', work, '--strip-components', '1'], { stdio: 'inherit' })
    copyFileSync(path.join(work, name), out)
    chmodSync(out, EXECUTABLE_MODE)
    writeFileSync(receipt, archive.sha256)
    console.log('ok', out)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
