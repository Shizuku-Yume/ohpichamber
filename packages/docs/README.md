# Product documentation source

This directory holds the product documentation source for OhPiChamber, read directly on GitHub and packaged as an archive on release or manual dispatch.

## Layout

- `content/docs/*.mdx`: English docs pages (source of truth)
- `content/docs/<locale>/*.mdx`: translations mirroring English filenames (`de/`, `es/`, `fr/`, `ja/`, `ko/`, `nl/`, `pl/`, `pt-br/`, `tr/`, `uk/`, `zh-cn/`); see [CONTRIBUTING.md](./CONTRIBUTING.md)
- `sidebar.config.json`: navigation sections and localized labels
- `CONTRIBUTING.md`: authoring guide for adding pages, sections, and translations
- `DEPLOYMENT.md`: docs validation and source archive packaging

## Local validation

Run from repo root:

```bash
bun run docs:validate
```

This checks that:

- every MDX page under `content/docs/` has `title` and `description` frontmatter
- every link in `sidebar.config.json` resolves to an existing MDX route

## Packaging

Documentation source lives in `packages/docs/` and is not deployed to a separate website repository. `.github/workflows/docs-source.yml` runs `bun run docs:validate` and packages `openchamber-docs-source-<sha>.tar.gz` as a workflow artifact (and release asset on release or manual dispatch with `release_tag`). See [DEPLOYMENT.md](./DEPLOYMENT.md).
