import { marker, stable, matchesPackage, targets } from '../../shared/updates.js'

const MAX_TEXT = 240
const validText = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT

// One public GitHub Latest response supplies the release, asset metadata and
// history. Keep plain text highlights in the tag, independent of the live branch.
export function updateManifest(version, history, files) {
  if (!stable(version) || !Array.isArray(history) || !history.some((item) => item.version === version))
    throw new Error('Add the stable release to docs/releases/updates.json')
  for (const item of history) {
    if (
      !stable(item.version) ||
      !validText(item.category) ||
      !validText(item.text) ||
      (item.platform !== undefined && !['desktop', 'mac', 'linux', 'pi', 'web'].includes(item.platform)) ||
      (item.critical !== undefined && typeof item.critical !== 'boolean')
    )
      throw new Error('Invalid Kept release highlight')
  }
  for (const target of targets) {
    if (files.filter((file) => matchesPackage(version, target, file)).length !== 1)
      throw new Error('Expected exactly one Kept download for ' + target)
  }
  const data = JSON.stringify(history)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('--', '\\u002d\\u002d')
  return '<!-- ' + marker + ' ' + data + ' -->'
}
