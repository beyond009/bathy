# Contributing

- Open an issue first for anything larger than a small fix, so we can agree on the approach.
- Keep pull requests focused, and run `npm run check` in each directory you changed.
- `chart-engine` has no runtime dependencies and `chart-compute` modules may not import
  anything; please keep it that way.
- Changes that alter what is drawn should say so; CI runs the demo through a fixed set of
  gestures in headless Chromium (`npm run test:visual`).

The main branch here is written by an automatic sync from the upstream repository. An
accepted pull request is applied there with its commits and authorship kept, and appears
here in the next sync; the pull request is then closed with a link to that commit.
