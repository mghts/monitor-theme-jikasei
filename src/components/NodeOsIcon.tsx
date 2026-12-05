import { Monitor } from "lucide-react"

import { osName } from "@/lib/format"
import { osIconPaths } from "@/lib/os-icons"
import { operatingSystem } from "@/lib/summary"

const icons = new Map<string, keyof typeof osIconPaths>([
  ["AlmaLinux", "almalinux"], ["Alpine", "alpinelinux"], ["Arch Linux", "archlinux"],
  ["CentOS", "centos"], ["CentOS Stream", "centos"], ["Debian", "debian"], ["Fedora", "fedora"],
  ["FreeBSD", "freebsd"], ["Linux", "linux"], ["macOS", "apple"], ["NixOS", "nixos"],
  ["openSUSE", "opensuse"], ["Red Hat Enterprise Linux", "redhat"], ["Rocky Linux", "rockylinux"],
  ["Ubuntu", "ubuntu"],
])

const windows = "M2 2h9v9H2zM13 2h9v9h-9zM2 13h9v9H2zM13 13h9v9h-9z"

export function NodeOsIcon({ os, kernel, className = "" }: { os: string; kernel: string; className?: string }) {
  const family = operatingSystem(os)
  if (family === "未上报") return null
  const key = icons.get(family)
  const isWindows = family === "Windows" || family === "Windows Server"
  const path = isWindows ? windows : key ? osIconPaths[key]
    : /\blinux\b/i.test(`${os} ${kernel}`) ? osIconPaths.linux : null
  const name = osName(os).trim() || family
  return (
    <span data-node-os={family} role="img" aria-label={`操作系统：${name}`} title={name}
      className={`inline-grid size-5 shrink-0 place-items-center text-muted-foreground ${className}`}>
      {path ? <svg aria-hidden="true" className="size-4 fill-current" viewBox="0 0 24 24"><path d={path} /></svg>
        : <Monitor aria-hidden="true" className="size-4" />}
    </span>
  )
}
