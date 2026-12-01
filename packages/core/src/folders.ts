import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { FolderListing } from "./types.ts";

/** Folders that are never a project folder. */
const SKIP = new Set(["$Recycle.Bin", "System Volume Information", "node_modules", "AppData", "Recovery", "PerfLogs", "Config.Msi"]);
const LIMIT = 500;

/** Subfolders of `path`, or this PC's starting places (home, desktop, documents, drives) for null. */
export function listFolders(path: string | null): FolderListing {
  if (path === null) return { path: null, parent: null, places: places(), folders: [] };
  const dir = resolve(path);
  const entries = readdirSync(dir, { withFileTypes: true });
  const folders = entries
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith(".") && !SKIP.has(e.name))
    .map((e) => ({ name: e.name, path: join(dir, e.name), git: existsSync(join(dir, e.name, ".git")) }))
    .sort((a, b) => a.name.localeCompare(b.name, "ko"))
    .slice(0, LIMIT);
  const parent = dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, places: places(), folders };
}

function places(): FolderListing["places"] {
  const home = homedir();
  const out: FolderListing["places"] = [{ name: "홈", path: home }];
  // OneDrive moves Desktop and Documents on many Windows PCs.
  const candidates: Array<[string, string[]]> = [
    ["바탕 화면", ["Desktop", "OneDrive/Desktop", "OneDrive/바탕 화면"]],
    ["문서", ["Documents", "OneDrive/Documents", "OneDrive/문서"]],
    ["다운로드", ["Downloads"]],
    ["OneDrive", ["OneDrive"]],
  ];
  for (const [name, rels] of candidates) {
    const found = rels.map((r) => join(home, r)).find((p) => existsSync(p));
    if (found) out.push({ name, path: found });
  }
  if (process.platform === "win32") {
    for (let c = 67; c <= 90; c++) {
      const drive = `${String.fromCharCode(c)}:\\`;
      if (existsSync(drive)) out.push({ name: `${String.fromCharCode(c)}: 드라이브`, path: drive });
    }
  } else {
    out.push({ name: "컴퓨터", path: "/" });
    if (process.platform === "darwin" && existsSync("/Volumes")) out.push({ name: "볼륨", path: "/Volumes" });
  }
  return out;
}

/** The modern Explorer folder dialog (IFileOpenDialog), kept above other windows. Prints the path as base64 UTF-8. */
const WINDOWS_DIALOG = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class YouhanessFolderDialog {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog {}
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint c, IntPtr f);
    void SetFileTypeIndex(uint i);
    void GetFileTypeIndex(out uint i);
    void Advise(IntPtr e, out uint c);
    void Unadvise(uint c);
    void SetOptions(uint o);
    void GetOptions(out uint o);
    void SetDefaultFolder(IShellItem i);
    void SetFolder(IShellItem i);
    void GetFolder(out IShellItem i);
    void GetCurrentSelection(out IShellItem i);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void GetResult(out IShellItem i);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem i);
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
  }
  public static string Pick(IntPtr owner, string title) {
    var d = (IFileDialog)new FileOpenDialog();
    uint o; d.GetOptions(out o);
    d.SetOptions(o | 0x20 | 0x40); // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM
    d.SetTitle(title);
    d.SetOkButtonLabel("폴더 선택");
    if (d.Show(owner) != 0) return null;
    IShellItem item; d.GetResult(out item);
    string path; item.GetDisplayName(0x80058000, out path); // SIGDN_FILESYSPATH
    return path;
  }
}
"@
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
$owner.StartPosition = 'CenterScreen'
# Started hidden (windowsHide), the first window shown takes that state; let it be this one.
$owner.Show(); $owner.Hide(); $owner.Show()
$owner.Activate()
$path = [YouhanessFolderDialog]::Pick($owner.Handle, '유하네스 프로젝트 폴더 선택')
$owner.Close()
if ($path) { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($path))) }
`;

/** Opens the OS's folder dialog on this PC and waits for the person. Null when cancelled. */
export async function pickFolder(): Promise<string | null> {
  if (process.platform === "win32") {
    const encoded = Buffer.from(WINDOWS_DIALOG, "utf16le").toString("base64");
    const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded]);
    return out.trim() ? Buffer.from(out.trim(), "base64").toString("utf8") : null;
  }
  if (process.platform === "darwin") {
    try {
      const out = await run("osascript", ["-e", 'POSIX path of (choose folder with prompt "유하네스 프로젝트 폴더 선택")']);
      return out.trim().replace(/\/$/, "") || null;
    } catch (err) {
      if (/-128/.test(String((err as { stderr?: string }).stderr ?? err))) return null; // cancelled
      throw err;
    }
  }
  try {
    const out = await run("zenity", ["--file-selection", "--directory", "--title=유하네스 프로젝트 폴더 선택"]);
    return out.trim() || null;
  } catch (err) {
    if ((err as { code?: unknown }).code === 1) return null; // cancelled
    throw new Error("이 PC에는 폴더 선택 창이 없습니다. 목록에서 고르세요.");
  }
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile(cmd, args, { windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) fail(Object.assign(err, { stderr }));
      else done(stdout);
    });
  });
}
