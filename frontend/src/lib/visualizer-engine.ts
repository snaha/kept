// Keep the engine and preset pack out of the initial renderer bundle.
export async function loadVisualizerEngine() {
  const [engine, pack] = await Promise.all([import('butterchurn'), import('butterchurn-presets')])
  return { engine: engine.default, pack: pack.default }
}
