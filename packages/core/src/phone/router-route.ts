import { execFile } from "node:child_process";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

export interface RouterRoute {
  gateway: string;
  address: string;
  publicNetwork?: boolean;
}

const exec = promisify(execFile);
const windowsRoute = `
$ErrorActionPreference = 'Stop'
$physical = @(Get-NetAdapter -Physical | Where-Object Status -eq Up | ForEach-Object InterfaceIndex)
$routes = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' |
  Where-Object { $physical -contains $_.InterfaceIndex -and $_.NextHop -ne '0.0.0.0' } |
  Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric }
foreach ($route in $routes) {
  $source = Find-NetRoute -RemoteIPAddress $route.NextHop -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue |
    Where-Object IPAddress | Select-Object -First 1
  if (!$source) { continue }
  $profile = Get-NetConnectionProfile -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue
  @{ gateway = $route.NextHop; address = $source.IPAddress; publicNetwork = ($profile.NetworkCategory -eq 'Public') } | ConvertTo-Json -Compress
  break
}
`;

const virtual = /^(?:tun|tap|utun|tailscale|wg|veth|docker|virbr|br-|ppp)/i;

export async function routerRoute(signal: AbortSignal): Promise<RouterRoute | undefined> {
  const run = async (program: string, args: string[]) =>
    (await exec(program, args, { signal, timeout: 8000, windowsHide: true, maxBuffer: 64 * 1024 })).stdout.trim();
  let route: RouterRoute | undefined;
  if (process.platform === "win32") {
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const output = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", windowsRoute]);
    if (output) route = JSON.parse(output) as RouterRoute;
  } else if (process.platform === "linux") {
    const defaults = JSON.parse(await run("ip", ["-j", "-4", "route", "show", "default"])) as
      { gateway?: string; dev: string; metric?: number }[];
    const best = defaults.filter((entry) => isIPv4(entry.gateway ?? "") && !virtual.test(entry.dev))
      .sort((a, b) => (a.metric ?? 0) - (b.metric ?? 0))[0];
    if (best?.gateway) {
      const [local] = JSON.parse(await run("ip", ["-j", "-4", "route", "get", best.gateway, "oif", best.dev])) as { prefsrc: string }[];
      if (local) route = { gateway: best.gateway, address: local.prefsrc };
    }
  } else if (process.platform === "darwin") {
    const output = await run("/sbin/route", ["-n", "get", "-inet", "default"]);
    const gateway = /^\s*gateway:\s+(\S+)/m.exec(output)?.[1];
    const name = /^\s*interface:\s+(\S+)/m.exec(output)?.[1];
    const address = name && !virtual.test(name) && networkInterfaces()[name]?.find((item) => item.family === "IPv4" && !item.internal)?.address;
    if (gateway && address) route = { gateway, address };
  }
  if (route && isIPv4(route.gateway) && isIPv4(route.address) && route.gateway !== route.address) return route;
}
