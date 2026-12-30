import { marker, matchesPackage, stable } from '../../../shared/updates'

export const DAY = 86_400_000
export const WEEK = 7 * DAY
const MAX_HIGHLIGHTS = 4
const MAX_TEXT = 240
const MAJOR_MINOR = 2
export type Preference = 'recommended' | 'every' | 'manual'
export type Install = { version: string; target: string; automatic: boolean }
export type Highlight = { category: string; text: string; version: string; critical?: boolean }
export type Release = { version: string; published: number; highlights: Highlight[]; file?: string; size?: number }
export type Reminders = { seen?: string; skipped?: string; later?: number; since?: number }

export function compare(a: string, b: string) {
  const other = b.split('.').map(Number)
  for (const [i, part] of a.split('.').entries()) {
    const diff = Number(part) - other[i]
    if (diff) return diff
  }
  return 0
}

export function platform(target: string) {
  if (target.startsWith('pi-')) return 'pi'
  if (target === 'mac' || target === 'portable-mac-arm64') return 'mac'
  if (target === 'web' || target === 'unknown') return target
  return 'linux'
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && !!value && !Array.isArray(value)
}

function relevant(item: unknown, install: Install, latest: string): item is Highlight {
  if (
    !record(item) ||
    !stable(item.version) ||
    compare(item.version, install.version) <= 0 ||
    compare(item.version, latest) > 0
  )
    return false
  const device = platform(install.target)
  if (item.platform && item.platform !== device && !(item.platform === 'desktop' && ['mac', 'linux'].includes(device)))
    return false
  return (
    typeof item.text === 'string' &&
    item.text.length <= MAX_TEXT &&
    typeof item.category === 'string' &&
    item.category.length <= MAX_TEXT
  )
}

export function parseRelease(raw: unknown, install: Install): Release {
  if (
    !record(raw) ||
    raw.draft !== false ||
    raw.prerelease !== false ||
    typeof raw.tag_name !== 'string' ||
    !raw.tag_name.startsWith('v') ||
    !Array.isArray(raw.assets) ||
    typeof raw.published_at !== 'string'
  )
    throw new Error('Expected a published stable release')
  const version = raw.tag_name.slice(1)
  const published = Date.parse(raw.published_at)
  if (!stable(version) || !Number.isFinite(published)) throw new Error('Invalid stable release')
  const files = raw.assets.filter(
    (asset) =>
      record(asset) &&
      asset.state === 'uploaded' &&
      typeof asset.name === 'string' &&
      matchesPackage(version, install.target, asset.name),
  )
  const asset = files.length === 1 ? files[0] : undefined
  const body = typeof raw.body === 'string' ? raw.body : ''
  const data = body.split('<!-- ' + marker + ' ')[1]?.split(' -->')[0]
  const history: unknown = data ? JSON.parse(data) : []
  if (!Array.isArray(history)) throw new Error('Invalid release history')
  const highlights = history
    .filter((item): item is Highlight => relevant(item, install, version))
    .sort((a, b) => compare(b.version, a.version))
  return {
    version,
    published,
    highlights,
    file: asset?.name,
    size: Number.isSafeInteger(asset?.size) && asset.size > 0 ? asset.size : undefined,
  }
}

export function summary(items: Highlight[]) {
  const categories = new Set<string>()
  return items
    .filter(({ category }) => {
      if (categories.has(category)) return false
      categories.add(category)
      return true
    })
    .slice(0, MAX_HIGHLIGHTS)
}

export function shouldNotify(install: Install, release: Release, mode: Preference, reminders: Reminders, now: number) {
  if (
    !install.automatic ||
    mode === 'manual' ||
    compare(release.version, install.version) <= 0 ||
    reminders.skipped === release.version ||
    (reminders.seen === release.version && !reminders.later)
  )
    return false
  const baseline = reminders.seen && compare(reminders.seen, install.version) > 0 ? reminders.seen : install.version
  const urgent = release.highlights.some((item) => item.critical === true && compare(item.version, baseline) > 0)
  if (reminders.later && now < reminders.later && !urgent) return false
  if (urgent || mode === 'every' || reminders.later) return true
  const line = (version: string) => version.split('.').slice(0, MAJOR_MINOR).join('.')
  return line(release.version) !== line(baseline) || now - (reminders.since ?? release.published) >= WEEK
}

export function installHint(target: string) {
  if (target.startsWith('portable-'))
    return 'Quit Kept. Extract the new portable folder separately and keep your existing Data folder when replacing the app.'
  if (target === 'mac')
    return 'Quit Kept, open the disk image and replace Kept in Applications. Your library stays in place.'
  if (target.startsWith('pi-'))
    return 'Extract the archive on your Pi. Stop playback and follow the update steps in README.md to keep your catalog.'
  if (target.startsWith('deb-')) return 'Quit Kept and open the Debian package with your software installer.'
  if (target.startsWith('linux-')) return 'Quit Kept, replace the AppImage and allow the new file to run.'
  if (target === 'web') return 'Update Kept on the computer serving this library, then reload this page.'
  return 'Choose the package that matches your current installation.'
}

export function downloadLabel(target: string) {
  if (target.startsWith('portable-')) return 'Download portable version'
  if (target === 'mac') return 'Download for Mac'
  if (target.startsWith('pi-')) return target === 'pi-arm64' ? 'Download for Pi (64-bit)' : 'Download for Pi (32-bit)'
  return target.startsWith('deb-') ? 'Download .deb' : 'Download AppImage'
}
