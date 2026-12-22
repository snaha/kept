import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const requests = new Map([
  ['build:mac', 'mac'],
  ['build:linux', 'linux'],
  ['build:all', 'both'],
])

function requestedPlatforms(payload) {
  if (payload.action === 'labeled') return requests.get(payload.label.name.toLowerCase())
  // GitHub can deliver opened after labeled when a PR starts with labels.
  if (payload.action !== 'opened') return
  const labels = new Set(payload.pull_request.labels.map((label) => requests.get(label.name.toLowerCase())))
  if (labels.has('both') || (labels.has('mac') && labels.has('linux'))) return 'both'
  if (labels.has('mac')) return 'mac'
  if (labels.has('linux')) return 'linux'
}

export function desktopPlan(event, payload, ref) {
  const tagged = event === 'push' && ref.startsWith('refs/tags/v')
  const manual = event === 'workflow_dispatch'
  const channel = tagged ? 'stable' : manual ? payload.inputs.channel : 'preview'
  const platforms = tagged
    ? 'both'
    : manual
      ? payload.inputs.platforms
      : event === 'pull_request' && requestedPlatforms(payload)
  return {
    channel,
    mac: platforms === 'both' || platforms === 'mac',
    linux: platforms === 'both' || platforms === 'linux',
    publish:
      tagged ||
      (manual && payload.inputs.edition !== 'compat' && channel === 'preview' && payload.inputs.publish === 'true'),
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_REF, GITHUB_OUTPUT } = process.env
  const plan = desktopPlan(GITHUB_EVENT_NAME, JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')), GITHUB_REF)
  for (const [key, value] of Object.entries(plan)) appendFileSync(GITHUB_OUTPUT, `${key}=${value}\n`)
}
