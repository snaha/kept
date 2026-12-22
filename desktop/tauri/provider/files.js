import { call } from 'platform'

export const mkdir = async (path) => call({ op: 'mkdir', path })
export const readFile = async (path, encoding) => call({ op: 'read', path, encoding })
export const writeFile = async (path, value) => call({ op: 'write', path, value })
export const rename = async (path, target) => call({ op: 'rename', path, target })
export const rm = async (path) => call({ op: 'remove', path })
