// Runs once as root inside the app's own Linux on Windows. Safe to run again.
// Lines starting with "STEP " are shown to the user.
export const SETUP_SCRIPT = String.raw`
set -eu
main() {   # a function, so that nothing below can read the rest of this script as its input
export DEBIAN_FRONTEND=noninteractive
APT="apt-get -qq -y -o Acquire::Retries=3 -o Dpkg::Use-Pty=0"

echo "STEP Installing Docker in it (a few minutes)…"
$APT update >/dev/null
$APT install --no-install-recommends ca-certificates curl gnupg iptables procps kmod docker.io docker-compose-v2 smbclient >/dev/null

# this Linux only runs Docker: no Windows programs inside it, no automatic mounts (see engine.ts)
cat > /etc/wsl.conf <<'CONF'
[automount]
enabled=false
[interop]
enabled=false
appendWindowsPath=false
[boot]
systemd=false
CONF

cat > /usr/local/bin/pd-run <<'RUN'
#!/bin/bash
# runs the command given as base64 of its NUL-separated arguments
mapfile -d "" -t argv < <(printf %s "$1" | base64 -d)
exec "${'$'}{argv[@]}"
RUN

cat > /usr/local/bin/pd-engine <<'ENGINE'
#!/bin/bash
# Docker for Photo Drives. It lives exactly as long as the app.
if docker info >/dev/null 2>&1; then exec sleep infinity; fi
rm -f /var/run/docker.pid /run/containerd/containerd.pid /var/run/docker/containerd/containerd.pid
exec dockerd
ENGINE
chmod 755 /usr/local/bin/pd-run /usr/local/bin/pd-engine
mkdir -p /mnt/pd /var/lib/photo-drives

# NVIDIA: only when Windows shares its card. If this fails, Immich still works, on the processor.
if [ -e /usr/lib/wsl/lib/libcuda.so.1 ] || [ -e /dev/dxg ]; then
  echo "STEP Turning on your graphics card…"
  if curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --batch --yes --dearmor -o /usr/share/keyrings/nvidia-container-toolkit.gpg &&
     curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list |
       sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit.gpg] https://#g' > /etc/apt/sources.list.d/nvidia-container-toolkit.list &&
     $APT update >/dev/null && $APT install nvidia-container-toolkit >/dev/null; then
    nvidia-ctk runtime configure --runtime=docker >/dev/null 2>&1 || echo "no graphics card support"
  else
    rm -f /etc/apt/sources.list.d/nvidia-container-toolkit.list
    echo "no graphics card support"
  fi
fi
apt-get clean
echo DONE
}
main </dev/null
`;
