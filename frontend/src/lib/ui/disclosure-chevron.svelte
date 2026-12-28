<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
  <path
    d="M4 6.5 9 11.5 14 6.5"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>

<style>
  svg {
    display: block;
    flex: none;
    margin-inline-start: auto;
    color: var(--ui-text-muted);
  }
  :global(button[aria-expanded='true']) > svg {
    transform: rotate(180deg);
  }
  @media (prefers-reduced-motion: no-preference) {
    svg {
      transition: transform 140ms ease;
    }
  }
</style>
