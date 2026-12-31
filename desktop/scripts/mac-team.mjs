import { spawnSync, execFileSync } from 'node:child_process'

export function signingTeam() {
  if (process.platform !== 'darwin') return
  if (process.env.GITHUB_ACTIONS) return process.env.KEPT_SIGNING_TEAM || undefined
  const result = spawnSync('git', ['config', '--local', '--get', 'kept.macSigningTeam'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  })
  if (result.status === 1) return
  if (result.status !== 0) throw new Error('Cannot read the local Mac signing configuration.')
  return result.stdout.trim()
}

export function teamEnvironment(env, team) {
  if (team === undefined) return env
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error('Expected a ten-character Apple team ID.')
  if (env.APPLE_TEAM_ID && env.APPLE_TEAM_ID !== team) throw new Error('Unexpected notarization team.')
  return { ...env, CSC_NAME: '(' + team + ')', KEPT_SIGNING_TEAM: team }
}

export function verifyTeam(app, team, run = execFileSync) {
  if (!team) return
  const requirement =
    'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "' +
    team +
    '"'
  run('/usr/bin/codesign', ['--verify', '--strict', '-R=' + requirement, app], { stdio: 'inherit' })
}
