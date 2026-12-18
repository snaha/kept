<script lang="ts">
  import SettingRow from './setting-row.svelte'
  import { LOOKUP_SENT, type LookupConsent } from './consent.svelte'
  let { value, onchange }: { value: LookupConsent | undefined; onchange: (choice: LookupConsent) => unknown } = $props()
</script>

<SettingRow
  label="Look up album details online"
  help="{LOOKUP_SENT} Off by default."
  checked={value === 'online'}
  onchange={(checked) => onchange(checked ? 'online' : 'offline')}
/>
