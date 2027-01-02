> This document was translated using Google Translate. Please refer to the original document [here](./README.ko.md).

# HaejeokRisuai

<img width="100%" src="./public/logo_typo.svg"/>

HaejeokRisuai is a fork of the [Risuai](https://github.com/kwaroran/Risuai) repository.

## Features

- Traffic/Memory Optimization

The database structure has been redesigned to fetch only the necessary data.

- Additional convenience features
- Ease of use/Accessibility

It supports cross-platform usage to ensure accessibility for everyone. Windows, macOS, and Linux are supported via Tauri, while Android builds are distributed as APKs using Capacitor.

UI improvements are also currently underway.

## Web Access
You can use HaejeokRisuai immediately by visiting [risuai.dev](https://risuai.dev). It utilizes `sqlite-wasm` for the database.

## Installation

### Using installation files from GitHub Releases (macOS, Linux, Windows, Android)

The [latest stable release](https://github.com/nevaeh5379/HaejeokRisuAI/releases/latest) uses a two-digit year, month, and monthly release number, such as `v26.12.1`. [All releases](https://github.com/nevaeh5379/HaejeokRisuAI/releases) also lists development builds prefixed with `b`.

Desktop and Android apps default to the installed release channel. Change it per device under **Settings → Advanced Settings → Update channel**. Starting at the next launch, the app offers only newer builds from the selected channel.

Support for arm64 and amd64 architectures is available for macOS, Linux, and Windows.
Android supports arm64 only.

### Ubuntu PPA and Arch Linux

The [Ubuntu PPA](./packaging/ppa/README.md) and [Arch repository](./packaging/arch/README.md) each offer both channels. Choose one package and use APT or pacman for updates.

| Channel | Ubuntu | Arch Linux |
| --- | --- | --- |
| Stable | `sudo apt install haejeok-risuai` | `sudo pacman -Syu haejeok-risuai` |
| Development | `sudo apt install haejeok-risuai-git` | `sudo pacman -Syu haejeok-risuai-git` |

On Ubuntu, add the PPA first.

```bash
sudo add-apt-repository ppa:nevaeh5379/haejeok-risuai
sudo apt update
```

### Launching the server using Termux
Please refer to the [Termux deployment guide](https://github.com/nevaeh5379/HaejeokRisuai/blob/main/deploy/termux/README.ko.md) for detailed instructions.

1. Update packages

`pkg update`

2. Install Haejeok-Risuai

`curl -fsSL https://raw.githubusercontent.com/nevaeh5379/HaejeokRisuAI/main/deploy/termux/install.sh | bash`

This will also install Node.js and PostgreSQL.

3. Start the Haejeok-Risuai service

`haejeok open`

Your browser will open automatically.

### Running with Docker

See the [Docker Deployment Guide](./docs/docker.md) for setup options, `.env` configuration, image channels, backups, and the full `HAEJEOK_*` environment variable reference.

Quickest one-line install (no repository clone needed):

```sh
curl -fsSL https://raw.githubusercontent.com/nevaeh5379/HaejeokRisuAI/main/install.sh | sh
```

Or clone the repository to run `docker compose` directly or use the guided installer (HTTPS/DDNS/reverse proxy):

```sh
git clone https://github.com/nevaeh5379/HaejeokRisuai.git
cd HaejeokRisuai

# Option A: Direct docker compose
cp .env.example .env   # set required passwords first
docker compose up -d

# Option B: Guided installer (Linux/macOS, Docker or Podman)
./risuai.sh install
```

### Other (WIP)

Documentation is currently in progress.

## Compatibility

It is compatible with databases backed up from the original [Risu](https://github.com/kwaroran/Risuai) and supports Plugin API V3.

If you encounter errors during restoration or experience plugin-related compatibility issues, please submit an [issue](https://github.com/nevaeh5379/HaejeokRisuai/issues).

The following features are not supported or provided:
- Risu account integration
- Plugin v2.0
- Plugin v2.1

## Pull Requests (PRs)
There are currently no restrictions regarding PRs. AI-generated code is also permitted.

## Terms
- [HaejeokRisuai TERMS](https://github.com/nevaeh5379/HaejeokRisuai/blob/main/docs/TERMS.md)
- [HaejeokRisuai PRIVACY](https://github.com/nevaeh5379/HaejeokRisuai/blob/main/docs/PRIVACY.md)
- [Upstream Risu Terms of Service](https://sv.risuai.xyz/hub/tos)
- [RisuRealm Content Rules](https://realm.risuai.net/help/content-rules)

RisuRealm and Risu account services are managed by the upstream Risu developers; we are not involved in their operation. HaejeokRisu does not provide Risu account services.