# dsh-community-guard

[中文说明](README.zh.md)

Lightweight **agent-side pre-install safety check + simple management + idle-plugin reminders** for **DSH community plugins**.

Instead of listing 10 capability categories and leaving you with a dozen "review needed" badges, it answers one question: *will installing this community plugin break my DSH host configuration?*

- **Scope**: DSH community plugins only. Excludes `@deepseek-ai/*` official bundles and cross-Agent imports (`xmarket`, `plugin-bridge`).
- **5 checks**: core entry/bundle tamper, install lifecycle scripts, `engines.dsh` compatibility, entry/patch file integrity, and non-core overrides/injects.
- **Agent tools (`community_guard_check`, `community_guard_install`)**: npm tarballs are unpacked in memory (size-capped, path-traversal safe), scripts and `!!js` expressions are never executed. `red` verdicts block install by default.
- **Idle reminders**: tracks non-`@deepseek-ai` plugins via public `llm/stream` and `tools/post-execute` events and reminds you when an enabled plugin has been idle for 7+ days (never disables anything automatically).

Open **Settings → Community Guard / 社区插件体检** after installing.

## Tests

```bash
node --test test/*.test.js
```

## License

MIT
