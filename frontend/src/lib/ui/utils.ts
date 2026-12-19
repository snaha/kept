export type WithElementRef<T, U extends HTMLElement = HTMLElement> = T & { ref?: U | null }
export type WithoutChildrenOrChild<T> = T extends unknown ? Omit<T, 'children' | 'child'> : never
