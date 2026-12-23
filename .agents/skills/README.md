# Kept project skills

The project keeps one copy of each third-party skill here. The matching entries in `.claude/skills` link to these directories. Each includes its upstream MIT licence.

| Skill | Use in Kept | Source |
| --- | --- | --- |
| frontend-ui-engineering | Component design, interactions and accessibility | [Addy Osmani](https://github.com/addyosmani/agent-skills/tree/702dac3bb2282d8c88c003acb15070e21331cd08/skills/frontend-ui-engineering) |
| performance-optimization | Measure frontend performance and check rendering and resource costs | [Addy Osmani](https://github.com/addyosmani/agent-skills/tree/702dac3bb2282d8c88c003acb15070e21331cd08/skills/performance-optimization) |
| code-review-and-quality | Engineering review alongside the project’s review-music workflow | [Addy Osmani](https://github.com/addyosmani/agent-skills/tree/702dac3bb2282d8c88c003acb15070e21331cd08/skills/code-review-and-quality) |
| ui-ux-pro-max | Search interaction, visual design and Svelte guidance | [Next Level Builder](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/8b5fb8cac306bca82d2842e99231f3ff561955ef/.claude/skills/ui-ux-pro-max) |

UI UX Pro Max runs locally with Python 3. From the repository root, try `python3 -B .agents/skills/ui-ux-pro-max/scripts/search.py "modal dialog focus" --domain ux`. Use the project’s DESIGN.md and existing Svelte components when evaluating the recommendations.

The UI UX Pro Max bundle includes the search tools, data validator, attribution and licence data. Its upstream repository tests depend on files outside the skill and are omitted. The security-and-hardening references in Addy’s review guide refer to the optional [upstream skill](https://github.com/addyosmani/agent-skills/tree/702dac3bb2282d8c88c003acb15070e21331cd08/skills/security-and-hardening).
