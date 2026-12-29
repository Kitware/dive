## Summary

<!-- What this changes and why. For a bug: what was broken and how to reproduce it. -->

**User workflow:**
<!-- Describe what the annotator does, step by step, from where they start to the result. Say where the feature is in the UI and what they see. For a change in behavior, describe how the workflow worked before and after. -->

## Changes

<!-- The main changes, grouped by area or file. -->

## Platforms

- [ ] Web
- [ ] Desktop
<!-- If only one platform is covered, explain why (e.g. desktop-first, with the web version in a follow-up) and what the other platform would need. -->

## Related VIAME work

<!-- If this depends on or pairs with VIAME changes: link the VIAME PR, branch or commit, the minimum VIAME version/build needed to test, and the merge order. Otherwise write "None". -->

## How to test locally

<!-- Branch, platform, commands to run, data to load (link any script in samples/scripts/), what to click, and what you should see. -->

1.

## Screenshots

<!-- Required for UI changes: the main new or changed elements. -->

## Testing done

- [ ] Client: `npm run lint && npm run lint:templates && npm run typecheck && npm test`
- [ ] Server: `tox -e lint,testunit`
- [ ] Exercised in the running web app
- [ ] Exercised in the desktop app
- [ ] Docs and screenshots in `docs/` updated

<!-- State anything that was not exercised. -->
