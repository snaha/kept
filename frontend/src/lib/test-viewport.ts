import { onTestFinished } from 'vitest'
import { page } from 'vitest/browser'

const DESKTOP_WIDTH = 1024
const DESKTOP_HEIGHT = 768
const PHONE_WIDTH = 390
const PHONE_HEIGHT = 844

export async function useViewport(size: 'desktop' | 'phone') {
  const { innerWidth, innerHeight } = window
  onTestFinished(() => page.viewport(innerWidth, innerHeight))
  if (size === 'desktop') await page.viewport(DESKTOP_WIDTH, DESKTOP_HEIGHT)
  else await page.viewport(PHONE_WIDTH, PHONE_HEIGHT)
}
