import { EventEmitter } from 'node:events'

// Only replace the audio process. Exercise the shipped command and position logic.
export function createFixture(context, module) {
  return module.createAdapter(context, () => {
    const child = new EventEmitter()
    child.kill = () => queueMicrotask(() => child.emit('close'))
    queueMicrotask(() => child.emit('spawn'))
    return child
  })
}
