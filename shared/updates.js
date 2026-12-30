// Treat release metadata and the renderer as untrusted. Construct every external
// URL from a stable version and the package names produced by our build jobs.
export const releases = 'https://github.com/snaha/kept/releases'
export const feed = 'https://api.github.com/repos/snaha/kept/releases/latest'
export const marker = 'kept-updates-v1'
export const targets = [
  'mac',
  'linux-x64',
  'linux-arm64',
  'deb-x64',
  'deb-arm64',
  'portable-mac-arm64',
  'portable-linux-arm64',
  'portable-linux-x64',
  'pi-arm64',
  'pi-armv6',
]
export const stable = (version) =>
  typeof version === 'string' && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(version)

export function matchesPackage(version, target, file) {
  if (!stable(version) || typeof file !== 'string' || !targets.includes(target)) return false
  if (target.startsWith('portable-')) {
    const prefix = /^Kept-stable-[a-f0-9]{7}-/.exec(file)?.[0]
    if (!prefix) return false
    const base = prefix + target
    return target === 'portable-mac-arm64'
      ? [base + '.zip', base + '-not-notarized.zip'].includes(file)
      : file === base + '.tar.gz'
  }
  const base = 'Kept-' + version
  if (target === 'mac') return [base + '-arm64.dmg', base + '-arm64-not-notarized.dmg'].includes(file)
  if (target.startsWith('pi-')) return file === base + '-' + target + '.tar.gz'
  if (target.startsWith('deb-'))
    return file === 'kept-desktop_' + version + (target === 'deb-x64' ? '_amd64.deb' : '_arm64.deb')
  return file === base + (target === 'linux-x64' ? '.AppImage' : '-arm64.AppImage')
}

export function releaseUrl(version, target, file) {
  if (!stable(version)) throw new Error('Invalid release version')
  if (file === undefined) return releases + '/tag/v' + version
  if (!matchesPackage(version, target, file)) throw new Error('Unexpected Kept package')
  return releases + '/download/v' + version + '/' + file
}
