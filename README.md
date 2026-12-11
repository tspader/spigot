# spigot

## Install

```sh
bun install
cd packages/cli && bun link
spigot-daemon
```

## Configure

In spigot, a source of messages has a *provider*, like `github-issues`, or `imessage`. The provider's code bridges the underlying stream (usually just HTTP, but not always) with spigot. For example, if you wanted to archive the issues for this very GitHub repository, you'd put the following in `~/.config/spigot/config.toml`:

```toml
[sources.spigot]
provider = "github-issues"
repo = "tspader/spigot"
token = "ghp_..."
```

Providers can have their own data, like the `token` which the GitHub Issues provider uses to authenticate requests. The Hacker News provider, for example, is unauthenticated, but has two custom fields: `from`, the time to start syncing from, and `settle`, how long to wait before recording a final score:

```toml
[sources.hn]
provider = "hn"
from = 40000000
settle = 2
```

## Providers

Out of the box:
- GitHub Issues (and PRs)
- GitHub Discussions
- Zulip
- iMessage
- Hacker News
- Google Groups
