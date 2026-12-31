import { signingTeam, teamEnvironment } from './mac-team.mjs'
import { requireMacDistribution, macDownloadNotice } from './mac-distribution.mjs'

const env = teamEnvironment(process.env, signingTeam())
const configuration = requireMacDistribution(env)
console.log(
  configuration.developerSigned && configuration.notarizationConfigured
    ? 'Signing and notarization configured; app verification pending.'
    : macDownloadNotice(false, { productName: process.env.MUSIC_CHANNEL === 'preview' ? 'Kept Preview' : 'Kept' }),
)
