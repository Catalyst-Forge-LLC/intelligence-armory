# ia usb build, with this repo installed inside the image.
# Do not mount the host checkout. Windows pnpm junctions point at drive
# letters that do not exist in the container, and Node 20 has no node:sqlite.
# node:sqlite needs Node 22.13 or newer. pnpm is the packageManager pin;
# corepack prepare --activate reads it from package.json.
# The container needs --privileged because the disk image is assembled with
# mounts and grub-install.
FROM node:22-bookworm

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    debootstrap \
    debian-archive-keyring \
    dosfstools \
    e2fsprogs \
    grub-common \
    grub-efi-amd64-bin \
    grub-pc-bin \
    mtools \
    parted \
    python3 \
    squashfs-tools \
    sudo \
    tar \
    xorriso \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /src
COPY . .
RUN corepack prepare --activate \
  && corepack pnpm install --frozen-lockfile \
  && corepack pnpm build

ENTRYPOINT ["node", "/src/packages/cli/dist/main.js"]
