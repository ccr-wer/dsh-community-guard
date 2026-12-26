# dsh-community-guard

[中文说明](README.zh.md)

Lightweight **pre-install preview + simple management + snapshot rollback** for **DSH community plugins**.

Instead of listing 10 capability categories and leaving you with a dozen "review needed" badges, it answers one question: *will installing this community plugin break my DSH host configuration?*

- **Scope**: DSH community plugins only. Excludes `@deepseek-ai/*` official bundles and cross-Agent imports (`xmarket`, `plugin-bridge`).
- **5 checks**: core entry/bundle tamper, install lifecycle scripts, `engines.dsh` compatibility, entry/patch file integrity, and non-core overrides/injects.
- **Pre-install preview without touching disk**: npm tarballs are unpacked in memory (size-capped, path-traversal safe), scripts and `!!js` expressions are never executed.
- **Snapshots & rollback**: `package.json`, `cordis.patch.yml`, and `pnpm-lock.yaml` are backed up automatically before any install made through the plugin's Settings page.

Open **Settings → Community Guard / 社区插件体检** after installing.

## Tests

```bash
node --test test/*.test.js
```

## License

MIT
