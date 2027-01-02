# Arch Linux Pacman Repository (`arch.risuai.dev`)

This directory contains the Arch Linux packaging recipe (`PKGBUILD`) and local
container build helper for publishing `haejeok-risuai-git` (development builds,
versioned `r<build-number>.g<short-sha>`) to the custom pacman repository hosted
at `https://arch.risuai.dev`.

The same repository also serves `haejeok-risuai` for stable tags such as
`v26.12.1` (package version `26.12.1`). The packages conflict with each other.
Install the desired package to switch channels. Pacman handles updates.

## Architecture & Build Strategy

Packages are built natively for both `x86_64` and `aarch64` inside Arch Linux
containers so that shared library bindings (`webkit2gtk-4.1`, `openssl`,
`gtk3`, etc.) match Arch's rolling-release ABI:

- `x86_64`: `archlinux:base-devel` on `ubuntu-24.04`
- `aarch64`: `menci/archlinuxarm:base-devel` on `ubuntu-22.04-arm`

## End-User Installation

Users add the signing key once and append the repository to `/etc/pacman.conf`:

```bash
curl -fsSL https://arch.risuai.dev/haejeok-risuai.gpg | sudo pacman-key --add -
sudo pacman-key --lsign-key <FINGERPRINT>
```

Add to `/etc/pacman.conf`:

```ini
[haejeok-risuai]
Server = https://arch.risuai.dev/$arch
```

For stable releases run `sudo pacman -Syu haejeok-risuai`. For development builds run

```bash
sudo pacman -Syu haejeok-risuai-git
```

## One-Time Cloudflare R2 & Signing Key Setup

1. **Create a Cloudflare R2 bucket** (for example `haejeok-risuai-arch-repo`) in the
   Cloudflare dashboard.
2. **Attach the custom domain** `arch.risuai.dev` to that R2 bucket under
   *R2 → Bucket → Settings → Public access → Custom Domains*.
3. **Create an R2 API token** with *Object Read & Write* permission scoped to
   that bucket, and record:
   - Account ID (`R2_ACCOUNT_ID`)
   - Access Key ID (`R2_ACCESS_KEY_ID`)
   - Secret Access Key (`R2_SECRET_ACCESS_KEY`)
4. **Generate a dedicated OpenPGP signing key** for the Arch repository:
   ```bash
   gpg --quick-generate-key "Haejeok RisuAI Arch Repo <repo@risuai.dev>" rsa4096 sign never
   gpg --list-secret-keys --keyid-format LONG "repo@risuai.dev"
   gpg --armor --export-secret-keys <FINGERPRINT> > arch-repo-private.asc
   ```
5. **Configure GitHub Actions secrets** in the repository settings:
   - `ARCH_GPG_PRIVATE_KEY`: contents of `arch-repo-private.asc`
   - `ARCH_GPG_PASSPHRASE`: passphrase for the key (may be empty for an unprotected CI key)
   - `R2_ACCOUNT_ID`: Cloudflare account ID
   - `R2_ACCESS_KEY_ID`: R2 API token Access Key ID
   - `R2_SECRET_ACCESS_KEY`: R2 API token Secret Access Key
   - `R2_ARCH_BUCKET`: R2 bucket name (defaults to `haejeok-risuai-arch-repo` if omitted)

If `ARCH_GPG_PRIVATE_KEY` or the R2 credentials are not configured, the
automatic `Publish Arch Repo` workflow still builds the packages and finishes
with a warning without attempting to publish.

## Local Container Build

From the repository root (requires Docker or Podman):

```bash
./packaging/arch/build-arch-package.sh
```

For a stable build, check out its tag and run `STABLE_TAG=v26.12.1 ./packaging/arch/build-arch-package.sh`.

Or specify `<build-number>` and `<pkgrel>` explicitly:

```bash
./packaging/arch/build-arch-package.sh 7376 1
```

The resulting package is written to `dist-arch/<arch>/`.
