# Linux tools for `ia usb build`. The image is assembled with mounts and
# grub-install, so the container needs --privileged.
FROM node:20-bookworm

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
  && rm -rf /var/lib/apt/lists/*

WORKDIR /src
