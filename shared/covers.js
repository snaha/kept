// The IDs of covers. The music server's are its own ('al-…', 'mf-…'). One the user chose is 'kept:' and the hash of its
// bytes, and is served by Kept at /covers/<hash>, to the window and to phones alike. Types: covers.d.ts.
const UPLOADED = 'kept:'
const HASH = /^[a-f\d]{64}$/
export const COVER_PATH = '/covers/'

export const uploadedCover = (hash) => `${UPLOADED}${hash}`
export const isUploadedCover = (id) =>
  typeof id === 'string' && id.startsWith(UPLOADED) && HASH.test(id.slice(UPLOADED.length))
export const uploadedCoverPath = (id) => `${COVER_PATH}${id.slice(UPLOADED.length)}`
// The hash in a /covers/ path, or undefined when it is not one.
export const coverHash = (pathname) => {
  const hash = pathname.startsWith(COVER_PATH) ? pathname.slice(COVER_PATH.length) : ''
  return HASH.test(hash) ? hash : undefined
}
